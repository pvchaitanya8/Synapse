import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'

export type OnboardingAnswers = {
  role: 'student' | 'professional' | 'creator' | 'developer' | null
  useCase: 'personal' | 'team' | 'research' | 'creative' | null
  teamSize: 'solo' | 'small' | 'large' | null
}

type OnboardingState = {
  isComplete: boolean
  isLoading: boolean
  answers: OnboardingAnswers
  checkCompletion: () => Promise<void>
  markComplete: () => Promise<void>
  setAnswer: <K extends keyof OnboardingAnswers>(key: K, value: OnboardingAnswers[K]) => void
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  isComplete: false,
  isLoading: false,
  answers: { role: null, useCase: null, teamSize: null },

  checkCompletion: async () => {
    set({ isLoading: true })
    try {
      const complete = await invoke<boolean>('is_onboarding_complete')
      set({ isComplete: complete })
    } catch {
      set({ isComplete: false })
    } finally {
      set({ isLoading: false })
    }
  },

  markComplete: async () => {
    // 1. Set local SQLite flag
    await invoke('mark_onboarding_complete')
    // 2. Fire-and-forget backend POST (catch and ignore errors)
    try {
      await invoke('complete_onboarding_remote')
    } catch {
      // Onboarding completion is best-effort synced to server
    }
    // 3. Update local state
    set({ isComplete: true })
  },

  setAnswer: (key, value) =>
    set((state) => ({
      answers: { ...state.answers, [key]: value },
    })),
}))
