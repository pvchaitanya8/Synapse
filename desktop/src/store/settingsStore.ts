import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { invoke } from '@tauri-apps/api/core'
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
    (set) => ({
      isMinimalMode: false,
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

      setMinimalMode: async (enabled: boolean) => {
        set({ isLoading: true, error: null })
        try {
          // Sync to backend (sets AtomicBool for background engines)
          await invoke('set_minimal_mode', { enabled })
          set({ isMinimalMode: enabled, isLoading: false })
        } catch {
          set({
            isMinimalMode: enabled,
            isLoading: false,
            error: 'Minimal mode saved locally, but backend sync failed.',
          })
        }
      },

      toggleVoice: () => {
        set((state) => ({ voiceEnabled: !state.voiceEnabled }))
      },
    }),
    {
      name: 'synapse-settings',
      partialize: (state) => ({
        isMinimalMode: state.isMinimalMode,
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
