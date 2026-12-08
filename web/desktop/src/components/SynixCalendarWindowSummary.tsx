import type { SynixCalendarWindow } from '../types/synix'
import type { SynixCalendarSelection } from '../utils/synixCalendarWindow'

export default function SynixCalendarWindowSummary({ window, selection }: { window?: SynixCalendarWindow; selection?: SynixCalendarSelection }) {
  if (!window && !selection) return null
  return <dl className="synix-calendar-summary" aria-label="Retained Calendar window">
    <div><dt>From</dt><dd>{window?.start_time ?? (selection?.startDay || 'Not selected')}</dd></div>
    <div><dt>{window ? 'Until (exclusive)' : 'Through'}</dt><dd>{window?.end_time ?? (selection?.endDay || 'Not selected')}</dd></div>
    <div><dt>Timezone</dt><dd>{window?.timezone ?? selection?.timezone}</dd></div>
    {!window && <div><dt>Status</dt><dd>Incomplete date edits. Review the dates before sending.</dd></div>}
  </dl>
}
