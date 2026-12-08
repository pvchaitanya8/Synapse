import type { To } from 'react-router-dom'
import type { GraphEntityType } from '../components/KnowledgeGraphFiltersData'
import { isResearchDesign } from '../platform/runtime'
import { useAuthStore } from '../store/authStore'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { dateKeyAt } from './calendarModel'

/** Revalidate current ownership and selection before changing either shell's route. */
export function openGraphEntity(type: GraphEntityType, id: string, vaultId: string,
  location: { search: string; hash: string }): To {
  const auth = useAuthStore.getState(), workspace = useWorkspaceStore.getState()
  const vault = workspace.vaults.find(item => item.id === vaultId && !item.is_deleted)
  if (!auth.isAuthenticated || auth.isLocked || !auth.user || !vault
    || workspace.activeVaultId !== vaultId || vault.user_id !== auth.user.id) {
    throw new Error('This workspace is no longer available. Reopen your vault to continue.')
  }
  const userId = auth.user.id

  const entity = type === 'page' ? workspace.pages.find(item => item.id === id)
    : type === 'canvas' ? workspace.canvases.find(item => item.id === id)
    : type === 'quest' ? useQuestStore.getState().quests.find(item => item.id === id)
    : type === 'calendar_event' ? useCalendarStore.getState().events.find(item => item.id === id)
    : useCaptureStore.getState().captures.find(item => item.id === id && item.user_id === userId)
  if (!entity || entity.is_deleted || entity.vault_id !== vaultId) {
    throw new Error('This item is unavailable or in Trash. Refresh the graph or restore it from Trash.')
  }
  if (type === 'q_card' && vault.vault_type !== 'cloud') {
    throw new Error('Capture is available in cloud vaults only.')
  }

  // Resolve dates first, so invalid legacy timestamps cannot partially change selection.
  const calendar = useCalendarStore.getState()
  let eventDay: string | undefined
  if (type === 'calendar_event') {
    const event = calendar.events.find(item => item.id === id)!
    try { eventDay = dateKeyAt(event.start_time, calendar.displayTimezone) }
    catch { throw new Error('This event has an invalid date. Refresh the calendar before opening it.') }
  }
  const research = isResearchDesign()
  const search = new URLSearchParams(research ? '' : location.search)
  search.delete('capture')
  if (type === 'q_card') search.set('capture', id)
  if (research && type === 'quest') search.set('scope', 'all')
  const route = type === 'page' ? `page/${encodeURIComponent(id)}`
    : type === 'canvas' ? `canvas/${encodeURIComponent(id)}`
    : type === 'quest' ? 'quests' : type === 'calendar_event' ? 'calendar' : 'inbox'

  if (type === 'page') workspace.setActivePage(id)
  else if (type === 'canvas') workspace.setActiveCanvas(id)
  else if (type === 'quest') {
    workspace.setActiveView('quests')
    useQuestStore.getState().setActiveQuestId(id)
  } else if (type === 'calendar_event') {
    workspace.setActiveView('calendar')
    calendar.setActiveEventId(id)
    calendar.setSelectedDate(eventDay!)
  } else workspace.setActiveView('inbox')
  return { pathname: research ? `/workspace/${encodeURIComponent(vaultId)}/${route}` : '/dashboard',
    search: search.toString(), hash: research ? '' : location.hash }
}
