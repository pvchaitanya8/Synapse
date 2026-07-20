import { describe, expect, it } from 'vitest'
import { parseQuestSmartCapture } from './questSmartCapture'

const NOW = new Date('2026-06-10T10:00:00+05:30')

describe('parseQuestSmartCapture', () => {
  it('extracts tomorrow due date and reminder time from title text', () => {
    const result = parseQuestSmartCapture('Pay rent tomorrow at 9am', NOW)

    expect(result.cleanTitle).toBe('Pay rent')
    expect(result.suggestions.map((suggestion) => suggestion.type)).toEqual(['due_date', 'reminder'])
    expect(result.suggestions.find((suggestion) => suggestion.type === 'due_date')?.payload.dueDate).toBe(
      new Date(2026, 5, 11, 9, 0, 0, 0).toISOString(),
    )
    expect(result.suggestions.find((suggestion) => suggestion.type === 'reminder')?.payload.remindAt).toBe(
      new Date(2026, 5, 11, 9, 0, 0, 0).toISOString(),
    )
  })

  it('detects recurrence and priority phrases', () => {
    const result = parseQuestSmartCapture('Workout weekdays high priority', NOW)

    expect(result.cleanTitle).toBe('Workout')
    expect(result.suggestions.find((suggestion) => suggestion.type === 'rrule')?.payload.rrule).toBe(
      'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    )
    expect(result.suggestions.find((suggestion) => suggestion.type === 'priority')?.payload.priority).toBe('high')
    expect(result.suggestions.find((suggestion) => suggestion.type === 'category')?.payload.category).toBe('Routine')
  })

  it('detects My Day and weekend intent without requiring AI', () => {
    const result = parseQuestSmartCapture('Review release plan this weekend my day urgent', NOW)

    expect(result.cleanTitle).toBe('Review release plan')
    expect(result.suggestions.find((suggestion) => suggestion.type === 'my_day')?.payload.myDayDate).toBe('2026-06-10')
    expect(result.suggestions.find((suggestion) => suggestion.type === 'priority')?.payload.priority).toBe('urgent')
    expect(result.suggestions.find((suggestion) => suggestion.type === 'category')?.payload.category).toBe('Main Quest')
  })
})
