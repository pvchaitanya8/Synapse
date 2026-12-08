import type { QuestAiProposalAction } from '../store/questStore'

const labels: Record<string, string> = {
  title: 'Title', description: 'Description', status: 'Status', priority: 'Priority',
  start_date: 'Start', due_date: 'Due', category: 'Category', estimate_minutes: 'Estimate',
  energy_level: 'Energy', my_day_date: 'My Day', is_starred: 'Important', collection_id: 'Collection',
}

function displayValue(key: string, value: unknown): string | null {
  if (value === null) return key === 'collection_id' ? 'Tasks' : 'Clear'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number' && Number.isFinite(value)) return key === 'estimate_minutes' ? `${value} minutes` : String(value)
  if (typeof value !== 'string') return null
  if (key === 'status') return ({ backlog: 'Backlog', todo: 'Not Started', in_progress: 'In Progress', done: 'Completed' } as Record<string, string>)[value] ?? value
  if (key === 'priority' || key === 'energy_level') return value.charAt(0).toUpperCase() + value.slice(1)
  if (['due_date', 'start_date', 'remind_at'].includes(key)) {
    const date = new Date(value)
    if (Number.isFinite(date.getTime())) return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(date)
  }
  return value || 'Clear'
}

export default function QuestAiProposalDetails({ action }: { action: QuestAiProposalAction }) {
  const raw = action.type === 'update_quest' || action.type === 'suggest_category' ? action.payload.fields : action.payload
  const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const rows = Object.entries(values).flatMap(([key, value]) => {
    const label = key === 'remind_at' ? 'Reminder' : labels[key]
    const text = label ? displayValue(key, value) : null
    return text === null ? [] : [{ key, label, text }]
  })
  if (!rows.length || action.type === 'create_subtask') return null
  return (
    <dl aria-label="Proposed changes" className="mt-2 grid gap-2 [border-top:var(--border-subtle)] pt-2">
      {rows.map(row => (
        <div key={row.key} className="grid min-w-0 grid-cols-[80px_minmax(0,1fr)] gap-2">
          <dt className="text-xs text-[var(--text-muted)]">{row.label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">{row.text}</dd>
        </div>
      ))}
    </dl>
  )
}
