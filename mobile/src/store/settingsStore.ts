import { create } from 'zustand'
import { api } from '../api/client'
import { mmkvCache } from '../cache/mmkvCache'

export type SoundProfile = 'digital' | 'melodic' | 'stringed' | 'signal' | 'resonance'
export type MobileThemeAccent = 'blue' | 'purple' | 'pink' | 'teal'
export type MobileLocale = 'en'
export type MobileLandingView = 'home' | 'last-used'

type SettingsState = {
  soundProfile: SoundProfile
  soundEnabled: boolean
  uiSoundsEnabled: boolean
  dndEnabled: boolean
  isMinimalMode: boolean
  autoLockTimeout: number
  locale: MobileLocale
  defaultLandingView: MobileLandingView
  themeAccent: MobileThemeAccent
  reduceMotion: boolean
  isSyncing: boolean
  error: string | null

  setSoundProfile: (p: SoundProfile) => void
  setSoundEnabled: (v: boolean) => void
  setUiSoundsEnabled: (v: boolean) => void
  setDndEnabled: (v: boolean) => void
  setMinimalMode: (v: boolean) => void
  setAutoLockTimeout: (v: number) => void
  setLocale: (v: MobileLocale) => void
  setDefaultLandingView: (v: MobileLandingView) => void
  setThemeAccent: (v: MobileThemeAccent) => void
  setReduceMotion: (v: boolean) => void
  syncSettingsToBackend: () => Promise<void>
  loadSettingsFromBackend: () => Promise<void>
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  soundProfile: mmkvCache.get<SoundProfile>('settings:soundProfile') ?? 'digital',
  soundEnabled: mmkvCache.get<boolean>('settings:soundEnabled') ?? true,
  uiSoundsEnabled: mmkvCache.get<boolean>('settings:uiSoundsEnabled') ?? true,
  dndEnabled: mmkvCache.get<boolean>('settings:dndEnabled') ?? false,
  isMinimalMode: mmkvCache.get<boolean>('settings:isMinimalMode') ?? false,
  autoLockTimeout: mmkvCache.get<number>('settings:autoLockTimeout') ?? 0,
  locale: mmkvCache.get<MobileLocale>('settings:locale') ?? 'en',
  defaultLandingView: mmkvCache.get<MobileLandingView>('settings:defaultLandingView') ?? 'home',
  themeAccent: mmkvCache.get<MobileThemeAccent>('settings:themeAccent') ?? 'blue',
  reduceMotion: mmkvCache.get<boolean>('settings:reduceMotion') ?? false,
  isSyncing: false,
  error: null,

  setSoundProfile: (p) => {
    set({ soundProfile: p })
    mmkvCache.set('settings:soundProfile', p)
    void get().syncSettingsToBackend()
  },

  setSoundEnabled: (v) => {
    set({ soundEnabled: v })
    mmkvCache.set('settings:soundEnabled', v)
    void get().syncSettingsToBackend()
  },

  setUiSoundsEnabled: (v) => {
    set({ uiSoundsEnabled: v })
    mmkvCache.set('settings:uiSoundsEnabled', v)
    void get().syncSettingsToBackend()
  },

  setDndEnabled: (v) => {
    set({ dndEnabled: v })
    mmkvCache.set('settings:dndEnabled', v)
    void get().syncSettingsToBackend()
  },

  setMinimalMode: (v) => {
    set({ isMinimalMode: v })
    mmkvCache.set('settings:isMinimalMode', v)
  },

  setAutoLockTimeout: (v) => {
    set({ autoLockTimeout: v })
    mmkvCache.set('settings:autoLockTimeout', v)
  },

  setLocale: (v) => {
    set({ locale: v })
    mmkvCache.set('settings:locale', v)
  },

  setDefaultLandingView: (v) => {
    set({ defaultLandingView: v })
    mmkvCache.set('settings:defaultLandingView', v)
  },

  setThemeAccent: (v) => {
    set({ themeAccent: v })
    mmkvCache.set('settings:themeAccent', v)
  },

  setReduceMotion: (v) => {
    set({ reduceMotion: v })
    mmkvCache.set('settings:reduceMotion', v)
  },

  syncSettingsToBackend: async () => {
    const state = get()
    set({ isSyncing: true, error: null })
    try {
      await api.patch('/users/settings', {
        sound_profile: state.soundProfile,
        sound_enabled: state.soundEnabled,
        ui_sounds_enabled: state.uiSoundsEnabled,
        dnd_enabled: state.dndEnabled,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sync settings'
      set({ error: message })
    } finally {
      set({ isSyncing: false })
    }
  },

  loadSettingsFromBackend: async () => {
    set({ isSyncing: true, error: null })
    try {
      const response = await api.get<{
        sound_profile: SoundProfile
        sound_enabled: boolean
        ui_sounds_enabled: boolean
        dnd_enabled: boolean
      }>('/users/settings')
      const data = response.data
      set({
        soundProfile: data.sound_profile ?? 'digital',
        soundEnabled: data.sound_enabled ?? true,
        uiSoundsEnabled: data.ui_sounds_enabled ?? true,
        dndEnabled: data.dnd_enabled ?? false,
      })
      mmkvCache.set('settings:soundProfile', data.sound_profile ?? 'digital')
      mmkvCache.set('settings:soundEnabled', data.sound_enabled ?? true)
      mmkvCache.set('settings:uiSoundsEnabled', data.ui_sounds_enabled ?? true)
      mmkvCache.set('settings:dndEnabled', data.dnd_enabled ?? false)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load settings'
      set({ error: message })
    } finally {
      set({ isSyncing: false })
    }
  },
}))
