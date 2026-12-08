import type { Quest } from '../types/workspace'
import { addCalendarDays, dateKeyAt, systemTimeZone } from './calendarModel'

type DayQuest = Pick<Quest, 'id' | 'vault_id' | 'status' | 'is_deleted' | 'my_day_date' | 'due_date'>

/** Civil deadlines stay civil; timestamp deadlines use the current local zone.
 * Ambiguous or invalid retained values are unavailable rather than guessed.
 */
export function questDueDay(value: string | null, timeZone = systemTimeZone()): string | null {
  if (!value) return null
  try {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? addCalendarDays(value, 0) : dateKeyAt(value, timeZone)
  } catch { return null }
}

/** Read projection only. A daily pin and the deadline remain independent fields. */
export function projectQuestDay(quests: readonly DayQuest[], vaultId: string | null, today: string, timeZone: string): {
  myDayIds: Set<string>; overdueIds: Set<string>;
} {
  const myDayIds = new Set<string>(), overdueIds = new Set<string>()
  if (!vaultId) return { myDayIds, overdueIds }
  for (const quest of quests) {
    if (quest.vault_id !== vaultId || quest.is_deleted || quest.status === 'done') continue
    const dueDay = questDueDay(quest.due_date, timeZone)
    if (quest.my_day_date === today || dueDay === today) myDayIds.add(quest.id)
    if (dueDay !== null && dueDay < today) overdueIds.add(quest.id)
  }
  return { myDayIds, overdueIds }
}
