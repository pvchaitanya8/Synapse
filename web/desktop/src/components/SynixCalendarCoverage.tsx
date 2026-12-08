import type { SynixCalendarContext, SynixCalendarPlanningSummary } from '../types/synix'
import { useWorkspaceStore } from '../store/workspaceStore'

const reasons = { record_limit: 'Saved event limit reached', occurrence_limit: 'Occurrence limit reached', expansion_limit: 'Recurrence expansion limit reached' }

export default function SynixCalendarCoverage(props: { context: SynixCalendarContext } | { summary: SynixCalendarPlanningSummary }) {
  const context = 'summary' in props ? props.summary : props.context
  const summary = 'summary' in props ? props.summary : null
  const count = summary ? summary.occurrence_count : (context as SynixCalendarContext).occurrences.length
  const vaultName = useWorkspaceStore(state => state.vaults.find(vault => vault.id === context.vault_id && !vault.is_deleted)?.name)
  const format = (iso: string) => new Date(iso).toLocaleString(undefined, { timeZone: context.window.timezone,
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return <details className="synix-calendar-coverage">
    <summary>Calendar context: {context.coverage === 'limited' ? 'Limited coverage' : 'Eligible events only'} <span>{count} occurrences</span></summary>
    <dl>
      <div><dt>Vault</dt><dd>{vaultName ?? 'Original cloud vault'}</dd></div>
      {summary && <div><dt>Captured</dt><dd>{format(summary.captured_at)}</dd></div>}
      <div><dt>From</dt><dd>{format(context.window.start_time)}</dd></div>
      <div><dt>Until (exclusive)</dt><dd>{format(context.window.end_time)}</dd></div>
      <div><dt>Timezone</dt><dd>{context.window.timezone}</dd></div>
      <div><dt>Coverage</dt><dd>{context.coverage === 'limited' ? 'Partial snapshot' : 'Complete within AI-eligible Calendar events'}</dd></div>
    </dl>
    {context.limit_reasons.length > 0 && <ul>{context.limit_reasons.map(reason => <li key={reason}>{reasons[reason] ?? reason}</li>)}</ul>}
    <p>Historical snapshot taken for this answer, not current availability. Private events, time blocks and other calendars are not included. This is not complete free/busy availability.</p>
  </details>
}
