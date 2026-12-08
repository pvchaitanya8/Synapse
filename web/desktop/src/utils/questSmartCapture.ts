import type { Quest } from '../types/workspace'

export type QuestSmartSuggestionType = 'due_date' | 'reminder' | 'rrule' | 'priority' | 'category' | 'my_day'

export type QuestSmartSuggestion =
  | {
      id: string
      type: 'due_date'
      label: string
      confidence: number
      isActive: boolean
      payload: { dueDate: string | null }
    }
  | {
      id: string
      type: 'reminder'
      label: string
      confidence: number
      isActive: boolean
      payload: { remindAt: string }
    }
  | {
      id: string
      type: 'rrule'
      label: string
      confidence: number
      isActive: boolean
      payload: { rrule: string | null }
    }
  | {
      id: string
      type: 'priority'
      label: string
      confidence: number
      isActive: boolean
      payload: { priority: Quest['priority'] }
    }
  | {
      id: string
      type: 'category'
      label: string
      confidence: number
      isActive: boolean
      payload: { category: string | null }
    }
  | {
      id: string
      type: 'my_day'
      label: string
      confidence: number
      isActive: boolean
      payload: { myDayDate: string | null }
    }

export type QuestSmartCaptureResult = {
  cleanTitle: string
  suggestions: QuestSmartSuggestion[]
}

const DAY_MS = 86_400_000
const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
}

const CATEGORY_PATTERNS: Array<{ category: string; pattern: RegExp }> = [
  { category: 'Routine', pattern: /\b(routine|habit|daily check|workout|exercise|meditat(?:e|ion)|journal)\b/i },
  { category: 'Event', pattern: /\b(event|meeting|appointment|call|interview|session)\b/i },
  { category: 'Main Quest', pattern: /\b(main quest|milestone|launch|release|ship|project)\b/i },
  { category: 'Side Quest', pattern: /\b(side quest|optional|errand|chores?)\b/i },
]

function startOfLocalDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate())
}

function localDate(value: Date): string {
  const month = `${value.getMonth() + 1}`.padStart(2, '0')
  const day = `${value.getDate()}`.padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

function isoAt(value: Date, hour = 0, minute = 0): string {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate(), hour, minute, 0, 0).toISOString()
}

function nextWeekday(base: Date, weekdayIndex: number): Date {
  const start = startOfLocalDay(base)
  const delta = (weekdayIndex - start.getDay() + 7) % 7 || 7
  return new Date(start.getTime() + delta * DAY_MS)
}

function nextWeekend(base: Date): Date {
  return nextWeekday(base, 6)
}

function parseTime(text: string): { hour: number; minute: number; matchedText: string } | null {
  const match = /\b(?:at|by|before|around)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text)
  if (!match) return null

  const rawHour = Number.parseInt(match[1] ?? '', 10)
  const minute = match[2] ? Number.parseInt(match[2], 10) : 0
  const meridiem = match[3]?.toLowerCase()
  if (!Number.isInteger(rawHour) || rawHour < 1 || rawHour > 23 || minute < 0 || minute > 59) {
    return null
  }

  let hour = rawHour
  if (meridiem === 'pm' && hour < 12) hour += 12
  if (meridiem === 'am' && hour === 12) hour = 0
  if (!meridiem && hour >= 1 && hour <= 7) hour += 12
  return { hour, minute, matchedText: match[0] }
}

function dueLabel(date: Date, prefix: string): string {
  return `${prefix} ${date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`
}

function normalizeTitle(input: string, removals: string[]): string {
  let value = input
  for (const removal of removals) {
    value = value.replace(new RegExp(escapeRegExp(removal), 'ig'), ' ')
  }
  return value
    .replace(/\b(high|urgent|low|medium)\s+priority\b/ig, ' ')
    .replace(/\burgent\b/ig, ' ')
    .replace(/\bimportant\b/ig, ' ')
    .replace(/\bmy day\b/ig, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function addSuggestion(suggestions: QuestSmartSuggestion[], suggestion: QuestSmartSuggestion): void {
  if (!suggestions.some((item) => item.type === suggestion.type)) {
    suggestions.push(suggestion)
  }
}

export function parseQuestSmartCapture(input: string, now: Date = new Date()): QuestSmartCaptureResult {
  const text = input.trim()
  const lower = text.toLowerCase()
  const suggestions: QuestSmartSuggestion[] = []
  const removals: string[] = []

  const baseDate = startOfLocalDay(now)
  let dueDate: Date | null = null
  let dueRemoval: string | null = null
  let dueTextPrefix = 'Due'

  const weekdayMatch = /\bnext\s+(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/i.exec(text)
  if (/\bthis weekend\b/i.test(text)) {
    dueDate = nextWeekend(baseDate)
    dueRemoval = 'this weekend'
    dueTextPrefix = 'Due this weekend'
  } else if (weekdayMatch) {
    const day = weekdayMatch[1]?.toLowerCase()
    if (day && WEEKDAY_INDEX[day] !== undefined) {
      dueDate = nextWeekday(baseDate, WEEKDAY_INDEX[day])
      dueRemoval = weekdayMatch[0]
      dueTextPrefix = 'Due'
    }
  } else if (/\btomorrow\b/i.test(text)) {
    dueDate = new Date(baseDate.getTime() + DAY_MS)
    dueRemoval = 'tomorrow'
    dueTextPrefix = 'Due tomorrow'
  } else if (/\btonight\b/i.test(text)) {
    dueDate = baseDate
    dueRemoval = 'tonight'
    dueTextPrefix = 'Due tonight'
  } else if (/\btoday\b/i.test(text)) {
    dueDate = baseDate
    dueRemoval = 'today'
    dueTextPrefix = 'Due today'
  } else if (/\bnext week\b/i.test(text)) {
    dueDate = new Date(baseDate.getTime() + 7 * DAY_MS)
    dueRemoval = 'next week'
    dueTextPrefix = 'Due next week'
  }

  const parsedTime = parseTime(text)
  if (dueDate) {
    removals.push(dueRemoval ?? '')
    addSuggestion(suggestions, {
      id: 'due-date',
      type: 'due_date',
      label: dueLabel(dueDate, dueTextPrefix),
      confidence: 0.9,
      isActive: true,
      payload: { dueDate: isoAt(dueDate, parsedTime?.hour ?? 0, parsedTime?.minute ?? 0) },
    })
  }

  if (parsedTime) {
    removals.push(parsedTime.matchedText)
    const reminderDate = dueDate ?? baseDate
    addSuggestion(suggestions, {
      id: 'reminder',
      type: 'reminder',
      label: `Remind ${new Date(isoAt(reminderDate, parsedTime.hour, parsedTime.minute)).toLocaleString(undefined, {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })}`,
      confidence: dueDate ? 0.86 : 0.72,
      isActive: true,
      payload: { remindAt: isoAt(reminderDate, parsedTime.hour, parsedTime.minute) },
    })
  }

  if (/\b(every day|daily)\b/i.test(text)) {
    removals.push(/\bevery day\b/i.test(text) ? 'every day' : 'daily')
    addSuggestion(suggestions, {
      id: 'rrule-daily',
      type: 'rrule',
      label: 'Repeats daily',
      confidence: 0.88,
      isActive: true,
      payload: { rrule: 'FREQ=DAILY;INTERVAL=1' },
    })
  } else if (/\bweekdays\b/i.test(text)) {
    removals.push('weekdays')
    addSuggestion(suggestions, {
      id: 'rrule-weekdays',
      type: 'rrule',
      label: 'Repeats weekdays',
      confidence: 0.9,
      isActive: true,
      payload: { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
    })
  } else if (/\bweekly\b/i.test(text)) {
    removals.push('weekly')
    addSuggestion(suggestions, {
      id: 'rrule-weekly',
      type: 'rrule',
      label: 'Repeats weekly',
      confidence: 0.84,
      isActive: true,
      payload: { rrule: 'FREQ=WEEKLY;INTERVAL=1' },
    })
  } else if (/\bmonthly\b/i.test(text)) {
    removals.push('monthly')
    addSuggestion(suggestions, {
      id: 'rrule-monthly',
      type: 'rrule',
      label: 'Repeats monthly',
      confidence: 0.84,
      isActive: true,
      payload: { rrule: 'FREQ=MONTHLY;INTERVAL=1' },
    })
  }

  const priority = /\burgent\b/i.test(text)
    ? 'urgent'
    : /\bhigh priority\b/i.test(text)
      ? 'high'
      : /\bmedium priority\b/i.test(text)
        ? 'medium'
        : /\blow priority\b/i.test(text)
          ? 'low'
          : null
  if (priority) {
    addSuggestion(suggestions, {
      id: `priority-${priority}`,
      type: 'priority',
      label: `${priority[0]?.toUpperCase() ?? ''}${priority.slice(1)} priority`,
      confidence: 0.88,
      isActive: true,
      payload: { priority },
    })
  }

  for (const item of CATEGORY_PATTERNS) {
    if (item.pattern.test(text)) {
      addSuggestion(suggestions, {
        id: `category-${item.category.toLowerCase().replace(/\s+/g, '-')}`,
        type: 'category',
        label: item.category,
        confidence: 0.64,
        isActive: true,
        payload: { category: item.category },
      })
      break
    }
  }

  if (/\bmy day\b/i.test(lower)) {
    addSuggestion(suggestions, {
      id: 'my-day',
      type: 'my_day',
      label: 'Add to My Day',
      confidence: 0.83,
      isActive: true,
      payload: { myDayDate: localDate(baseDate) },
    })
  }

  return {
    cleanTitle: normalizeTitle(text, removals.filter(Boolean)),
    suggestions,
  }
}
