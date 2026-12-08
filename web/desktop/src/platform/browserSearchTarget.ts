import { searchVault, type SearchResult, type SearchResultParent } from '../api/search'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { searchTagForVault, type SearchFilters } from '../store/searchStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { visibleRangeForView } from '../utils/calendarModel'
import { invalidateBrowserEntities } from './browserRepository'

export type SearchTarget = Pick<SearchResult, 'entity_type' | 'entity_id' | 'vault_id' | 'revision'> & {
  parent?: Pick<SearchResultParent, 'entity_type' | 'entity_id' | 'revision'>
}

export function searchResultKey(result: Pick<SearchTarget, 'entity_type' | 'entity_id'>): string {
  return result.entity_type + ':' + result.entity_id
}

export function searchTarget(result: SearchResult): SearchTarget {
  const { entity_type, entity_id, vault_id, revision, parent } = result
  return { entity_type, entity_id, vault_id, revision, parent: parent
    ? { entity_type: parent.entity_type, entity_id: parent.entity_id, revision: parent.revision } : undefined }
}

export async function confirmBrowserSearchTarget(
  target: SearchTarget, query: string, filters: SearchFilters, signal: AbortSignal, requireCurrent: () => void,
): Promise<SearchResult> {
  requireCurrent()
  invalidateBrowserEntities()
  const vaultId = target.vault_id
  let retained: { hlc_timestamp: string; is_deleted: boolean } | undefined
  const same = (row: { id: string; vault_id?: string | null }) => row.id === target.entity_id && row.vault_id === vaultId
  if (target.entity_type === 'page' || target.entity_type === 'block') {
    const workspace = useWorkspaceStore.getState()
    await workspace.loadPages(vaultId)
    requireCurrent()
    await workspace.loadBlocks()
    const current = useWorkspaceStore.getState()
    if (target.entity_type === 'block') {
      const parent = current.pages.find(row => row.id === target.parent?.entity_id && row.vault_id === vaultId)
      if (parent && !parent.is_deleted && parent.hlc_timestamp === target.parent?.revision) {
        retained = current.blocks.find(row => row.id === target.entity_id && row.page_id === parent.id)
      }
    } else retained = current.pages.find(same)
  } else if (target.entity_type === 'quest') {
    await useQuestStore.getState().loadQuests(vaultId)
    retained = useQuestStore.getState().quests.find(same)
  } else if (target.entity_type === 'calendar_event' || target.entity_type === 'time_block') {
    const calendar = useCalendarStore.getState()
    const { start, end } = visibleRangeForView(calendar.selectedDate, calendar.activeView, calendar.displayTimezone)
    if (target.entity_type === 'time_block') {
      await calendar.loadTimeBlocksForRange(vaultId, start, end)
      retained = useCalendarStore.getState().timeBlocks.find(same)
    } else {
      await calendar.loadEventsForRange(vaultId, start, end, { refresh: true })
      retained = useCalendarStore.getState().events.find(same)
    }
  } else {
    await useCaptureStore.getState().loadCaptures()
    retained = useCaptureStore.getState().captures.find(same)
  }
  requireCurrent()
  const checked = await searchVault({
    vaultId, query, entityTypes: [target.entity_type], targetId: target.entity_id, limit: 1,
    tagId: searchTagForVault(filters, vaultId), status: filters.status, start: filters.start, end: filters.end,
  }, signal)
  requireCurrent()
  const fresh = checked.results[0]
  if (!retained || retained.is_deleted || !target.revision || retained.hlc_timestamp !== target.revision
    || fresh?.entity_id !== target.entity_id || fresh.entity_type !== target.entity_type || fresh.vault_id !== vaultId
    || fresh.revision !== target.revision || fresh.parent?.entity_type !== target.parent?.entity_type
    || fresh.parent?.entity_id !== target.parent?.entity_id || fresh.parent?.revision !== target.parent?.revision) {
    throw new Error('Search result changed or is unavailable.')
  }
  return fresh
}
