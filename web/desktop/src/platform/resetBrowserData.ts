import { useWorkspaceStore } from '../store/workspaceStore'
import { useQuestStore } from '../store/questStore'
import { useQuestViewStore } from '../store/questViewStore'
import { useCaptureStore } from '../store/captureStore'
import { useCalendarStore } from '../store/calendarStore'
import { useTagStore } from '../store/tagStore'
import { useSynixStore } from '../store/synixStore'
import { useHabitStore } from '../store/habitStore'
import { useNotificationStore } from '../store/notificationStore'
import { clearBrowserRepository } from './browserRepository'
import { useSearchStore } from '../store/searchStore'
import { useOnboardingStore } from '../store/onboardingStore'

/** Shared in-memory reset. Durable recovery data is handled by the platform's sign-out owner. */
export function resetBrowserData() {
  clearBrowserRepository()
  useSearchStore.getState().clearResults()
  useSearchStore.setState(useSearchStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useQuestStore.setState(useQuestStore.getInitialState(), true)
  useQuestViewStore.setState(useQuestViewStore.getInitialState(), true)
  useCaptureStore.setState(useCaptureStore.getInitialState(), true)
  useCalendarStore.setState(useCalendarStore.getInitialState(), true)
  useTagStore.setState(useTagStore.getInitialState(), true)
  useSynixStore.setState(useSynixStore.getInitialState(), true)
  useHabitStore.setState(useHabitStore.getInitialState(), true)
  useNotificationStore.setState(useNotificationStore.getInitialState(), true)
  useOnboardingStore.setState(useOnboardingStore.getInitialState(), true)
}
