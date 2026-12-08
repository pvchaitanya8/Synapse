import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'
import { browserSessionGuard } from '../platform/browserSession'
import { readSynixMode, setSynixMode, type SynixMode } from '../platform/synixConnected'
import type { SoundProfile } from '../utils/soundEngine'

export type ContrastMode = 'default' | 'high'
export type TextScale = 0.85 | 1.0 | 1.15 | 1.3
export type Locale = 'en'
export type DefaultLandingView = 'hub' | 'last-used'

function applyContrastMode(mode: ContrastMode) {
  if (mode === 'high') {
    document.documentElement.dataset.contrast = 'high'
  } else {
    delete document.documentElement.dataset.contrast
  }
}

function applyTextScale(scale: TextScale) {
  document.documentElement.style.setProperty('--text-scale', String(scale))
}

function applyReduceMotion(enabled: boolean) {
  if (enabled) {
    document.documentElement.dataset.motion = 'reduce'
  } else {
    delete document.documentElement.dataset.motion
  }
}

interface SettingsState {
  isMinimalMode: boolean
  requestedMinimalMode: boolean | null
  modeStorageWarning: string | null
  browserMode: SynixMode | null
  voiceEnabled: boolean
  autoLockTimeout: number // in minutes (0 for disabled)
  locale: Locale
  defaultLandingView: DefaultLandingView
  soundProfile: SoundProfile      // default: 'digital'
  soundEnabled: boolean           // default: true
  uiSoundsEnabled: boolean        // default: true — gates Dynamic UI Soundscapes
  dndEnabled: boolean             // default: false
  contrastMode: ContrastMode      // default: 'default'
  textScale: TextScale            // default: 1.0
  reduceMotion: boolean           // default: false
  isLoading: boolean
  error: string | null

  // Actions
  setMinimalMode: (enabled: boolean) => Promise<void>
  synchronizeMinimalMode: () => Promise<void>
  refreshBrowserMode: (signal?: AbortSignal) => Promise<SynixMode>
  retireBrowserMode: () => void
  toggleVoice: () => void
  setAutoLockTimeout: (timeout: number) => void
  setLocale: (locale: Locale) => void
  setDefaultLandingView: (view: DefaultLandingView) => void
  setSoundProfile: (p: SoundProfile) => void
  setSoundEnabled: (v: boolean) => void
  setUiSoundsEnabled: (v: boolean) => void
  setDndEnabled: (v: boolean) => void
  setContrastMode: (mode: ContrastMode) => void
  setTextScale: (scale: TextScale) => void
  setReduceMotion: (enabled: boolean) => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => {
      let revision = 0
      let queue = Promise.resolve()
      let confirmed: { desktop: boolean; enabled: boolean } | null = null
      let pending: { enabled: boolean; promise: Promise<void> } | null = null

      const publishMode = (value: Partial<SettingsState>) => {
        try {
          set({ ...value, modeStorageWarning: null })
        } catch {
          // Persist writes after the in-memory update. Never lose the mode request
          // or strand its queue because local preference storage is unavailable.
          try {
            set({ modeStorageWarning: 'This mode could not be saved on this device. It applies only to this session.' })
          } catch { /* The warning is already visible in memory. */ }
        }
      }

      const synchronize = (enabled: boolean): Promise<void> => {
        if (pending?.enabled === enabled) return pending.promise
        const desktop = isDesktop()
        if (desktop && !pending && confirmed?.desktop === desktop && confirmed.enabled === enabled
          && get().isMinimalMode === enabled && !get().error) {
          if (get().modeStorageWarning) publishMode({})
          return Promise.resolve()
        }
        const current = ++revision
        const guard = desktop ? () => undefined : browserSessionGuard()
        const promise = queue.then(async () => {
          if (current !== revision) return
          try {
            let browserMode: SynixMode | undefined
            if (desktop) await invoke('set_minimal_mode', { enabled })
            else {
              const signal = new AbortController().signal
              guard()
              const prior = await readSynixMode(signal)
              guard()
              if (current !== revision) return
              browserMode = prior.minimal === enabled ? prior : await setSynixMode(prior, enabled, signal)
              guard()
            }
            confirmed = { desktop, enabled }
            if (current === revision) {
              pending = null
              publishMode({ isMinimalMode: enabled, ...(browserMode ? { browserMode } : {}),
                requestedMinimalMode: null, isLoading: false, error: null })
            }
          } catch {
            if (current === revision) {
              pending = null
              publishMode({ isMinimalMode: true, browserMode: null, isLoading: false,
                error: 'AI mode could not be confirmed. AI stays paused. Retry the mode change.' })
            }
            throw new Error('AI mode could not be confirmed.')
          }
        })
        // Register the owner before subscribers can schedule another synchronization.
        pending = { enabled, promise }
        queue = promise.catch(() => undefined)
        publishMode({ requestedMinimalMode: enabled, isMinimalMode: enabled || get().isMinimalMode,
          isLoading: true, error: null })
        return promise
      }

      return {
        isMinimalMode: false,
        requestedMinimalMode: null,
        modeStorageWarning: null,
        browserMode: null,
        voiceEnabled: true,
        autoLockTimeout: 0,
        locale: 'en',
        defaultLandingView: 'hub',
        soundProfile: 'digital',
        soundEnabled: true,
        uiSoundsEnabled: true,
        dndEnabled: false,
        contrastMode: 'default',
        textScale: 1.0,
        reduceMotion: false,
        isLoading: false,
        error: null,

        setAutoLockTimeout: (timeout: number) => {
          set({ autoLockTimeout: timeout })
        },

        setLocale: (locale: Locale) => set({ locale }),
        setDefaultLandingView: (view: DefaultLandingView) => set({ defaultLandingView: view }),

        setSoundProfile: (p: SoundProfile) => set({ soundProfile: p }),
        setSoundEnabled: (v: boolean) => set({ soundEnabled: v }),
        setUiSoundsEnabled: (v: boolean) => set({ uiSoundsEnabled: v }),
        setDndEnabled: (v: boolean) => set({ dndEnabled: v }),

        setContrastMode: (mode: ContrastMode) => {
          applyContrastMode(mode)
          set({ contrastMode: mode })
        },

        setTextScale: (scale: TextScale) => {
          applyTextScale(scale)
          set({ textScale: scale })
        },

        setReduceMotion: (enabled: boolean) => {
          applyReduceMotion(enabled)
          set({ reduceMotion: enabled })
        },

        setMinimalMode: (enabled: boolean) => synchronize(enabled).catch(() => undefined),
        synchronizeMinimalMode: () => synchronize(get().requestedMinimalMode ?? get().isMinimalMode),
        refreshBrowserMode: async (signal = new AbortController().signal) => {
          const guard = browserSessionGuard(), at = revision
          const previous = get().browserMode
          try {
            let mode = await readSynixMode(signal)
            guard(); signal.throwIfAborted()
            if (!pending && revision === at && mode.generation === 0 && !previous && get().isMinimalMode) {
              mode = await setSynixMode(mode, true, signal)
              guard(); signal.throwIfAborted()
            }
            if (!pending && revision === at) {
              publishMode({ browserMode: mode, isMinimalMode: mode.minimal, requestedMinimalMode: null, error: null })
            }
            return mode
          } catch (failure) {
            guard(); signal.throwIfAborted()
            if (!pending && revision === at) {
              publishMode({ browserMode: null, error: 'Current AI mode is unavailable. AI stays paused.' })
            }
            throw failure
          }
        },
        retireBrowserMode: () => {
          revision++
          pending = null
          publishMode({ browserMode: null, requestedMinimalMode: null, isLoading: false, error: null })
        },

        toggleVoice: () => {
          set((state) => ({ voiceEnabled: !state.voiceEnabled }))
        },
      }
    },
    {
      name: 'synapse-settings',
      partialize: (state) => ({
        isMinimalMode: state.requestedMinimalMode ?? state.isMinimalMode,
        voiceEnabled: state.voiceEnabled,
        autoLockTimeout: state.autoLockTimeout,
        locale: state.locale,
        defaultLandingView: state.defaultLandingView,
        soundProfile: state.soundProfile,
        soundEnabled: state.soundEnabled,
        uiSoundsEnabled: state.uiSoundsEnabled,
        dndEnabled: state.dndEnabled,
        contrastMode: state.contrastMode,
        textScale: state.textScale,
        reduceMotion: state.reduceMotion,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return
        applyContrastMode(state.contrastMode)
        applyTextScale(state.textScale)
        applyReduceMotion(state.reduceMotion)
      },
    }
  )
)
