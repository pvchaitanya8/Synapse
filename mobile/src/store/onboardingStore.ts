import { create } from 'zustand'
import { api } from '../api/client'
import { mmkvCache } from '../cache/mmkvCache'

export type OnboardingStep =
  | 'welcome'
  | 'questionnaire'
  | 'ai_engine'
  | 'secure_vault'
  | 'workspace'
  | 'complete'

const STEP_ORDER: readonly OnboardingStep[] = [
  'welcome',
  'questionnaire',
  'ai_engine',
  'secure_vault',
  'workspace',
  'complete',
] as const

type QuestionnaireAnswers = {
  usage_type: string
  role: string
  team_size: string
}

type OnboardingState = {
  isOnboardingComplete: boolean
  isCheckingStatus: boolean
  currentStep: OnboardingStep
  questionnaireAnswers: QuestionnaireAnswers
  isSubmitting: boolean
  error: string | null

  checkOnboardingStatus: () => Promise<void>
  setQuestionnaireAnswer: (key: keyof QuestionnaireAnswers, value: string) => void
  nextStep: () => void
  prevStep: () => void
  goToStep: (step: OnboardingStep) => void
  completeOnboarding: () => Promise<void>
}

export const useOnboardingStore = create<OnboardingState>((set, get) => ({
  isOnboardingComplete: mmkvCache.get<boolean>('onb:complete') ?? false,
  isCheckingStatus: false,
  currentStep: 'welcome',
  questionnaireAnswers: {
    usage_type: '',
    role: '',
    team_size: '',
  },
  isSubmitting: false,
  error: null,

  checkOnboardingStatus: async () => {
    set({ isCheckingStatus: true, error: null })
    try {
      const response = await api.get<{ completed: boolean; completed_at: string | null }>('/onboarding/status')
      const completed = response.data.completed
      set({ isOnboardingComplete: completed })
      mmkvCache.set('onb:complete', completed)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to check onboarding status'
      set({ error: message })
    } finally {
      set({ isCheckingStatus: false })
    }
  },

  setQuestionnaireAnswer: (key, value) => {
    set((s) => ({
      questionnaireAnswers: { ...s.questionnaireAnswers, [key]: value },
    }))
  },

  nextStep: () => {
    const { currentStep } = get()
    const idx = STEP_ORDER.indexOf(currentStep)
    if (idx < STEP_ORDER.length - 1) {
      set({ currentStep: STEP_ORDER[idx + 1] })
    }
  },

  prevStep: () => {
    const { currentStep } = get()
    const idx = STEP_ORDER.indexOf(currentStep)
    if (idx > 0) {
      set({ currentStep: STEP_ORDER[idx - 1] })
    }
  },

  goToStep: (step) => {
    set({ currentStep: step })
  },

  completeOnboarding: async () => {
    set({ isSubmitting: true, error: null })
    try {
      await api.post('/onboarding/complete')
      set({ isOnboardingComplete: true, currentStep: 'complete' })
      mmkvCache.set('onb:complete', true)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to complete onboarding'
      set({ error: message })
      throw err
    } finally {
      set({ isSubmitting: false })
    }
  },
}))
