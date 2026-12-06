import { create } from 'zustand'
import { invoke } from '../platform/invoke'
import { workspaceSessionGuard } from './workspaceMutation'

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

let readSequence = 0

export const useOnboardingStore = create<OnboardingState>((set) => ({
  isComplete: false,
  isLoading: false,
  answers: { role: null, useCase: null, teamSize: null },

  checkCompletion: async () => {
    const guard = workspaceSessionGuard(), sequence = ++readSequence
    const current = () => { try { guard(); return sequence === readSequence } catch { return false } }
    set({ isLoading: true })
    try {
      const complete = await invoke<boolean>('is_onboarding_complete')
      if (current()) set({ isComplete: complete })
    } catch {
      if (current()) set({ isComplete: false })
    } finally {
      if (current()) set({ isLoading: false })
    }
  },

  markComplete: async () => {
    const guard = workspaceSessionGuard()
    guard()
    // 1. Set local SQLite flag
    await invoke('mark_onboarding_complete')
    guard()
    // 2. Fire-and-forget backend POST (catch and ignore errors)
    try {
      await invoke('complete_onboarding_remote')
    } catch {
      // Onboarding completion is best-effort synced to server
    }
    guard()
    // 3. Update local state
    set({ isComplete: true })
  },

  setAnswer: (key, value) =>
    set((state) => ({
      answers: { ...state.answers, [key]: value },
    })),
}))
