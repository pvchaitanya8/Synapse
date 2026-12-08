import type { Habit } from '../types/workspace'

/** Match the supported habit contract without silently changing a custom rule. */
export function validateHabitFields(fields: Pick<Habit, 'name' | 'target_frequency' | 'target_count' | 'recurrence_rule'>): void {
  if (!fields.name.trim()) throw new Error('Habit name is required.')
  if (!['daily', 'weekly', 'monthly', 'custom'].includes(fields.target_frequency)) throw new Error('Choose a supported habit frequency.')
  if (!Number.isInteger(fields.target_count) || fields.target_count < 1 || fields.target_count > 2_147_483_647) {
    throw new Error('Target count must be a whole number between 1 and 2147483647.')
  }
  const rule = fields.recurrence_rule?.trim()
  if (fields.target_frequency === 'custom' && !rule) throw new Error('Enter a custom recurrence rule.')
  if (rule) {
    const frequency = rule.split(';').map(part => part.split('='))
      .find(([key]) => key?.trim().toUpperCase() === 'FREQ')?.[1]?.trim().toUpperCase()
    if (!frequency || !['DAILY', 'WEEKLY', 'MONTHLY'].includes(frequency)) {
      throw new Error('Custom recurrence must include FREQ=DAILY, FREQ=WEEKLY, or FREQ=MONTHLY.')
    }
  }
}
