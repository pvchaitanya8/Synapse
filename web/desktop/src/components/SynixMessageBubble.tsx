import { memo, useMemo } from 'react'
import type { PageRef, SynixMessage, SynixToolCallPayload } from '../types/synix'
import { parseToolPayload } from '../store/synixStore'
import CitationPill from './CitationPill'
import { CheckCircle2, Clock3, Sparkles, X } from './ui/icons'
import SynixCalendarCoverage from './SynixCalendarCoverage'

function toolLabel(tool: string): string {
  return tool.split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
}

function canReview(toolCall: SynixToolCallPayload): boolean {
  return Boolean(toolCall.result.review_draft) && ['pending', 'failed'].includes(toolCall.result.status ?? 'pending')
}

function detailRows(toolCall: SynixToolCallPayload): Array<[string, string]> {
  const args = toolCall.args
  const rows: Array<[string, string | null]> = []
  if (typeof args.title === 'string') rows.push(['Title', args.title])
  if (typeof args.due_date === 'string') rows.push(['Due', args.due_date])
  if (typeof args.start_time === 'string') rows.push(['Start', args.start_time])
  if (typeof args.end_time === 'string') rows.push(['End', args.end_time])
  if (typeof args.timezone === 'string') rows.push(['Timezone', args.timezone])
  if (typeof args.priority === 'string' && args.priority !== 'none') rows.push(['Priority', args.priority])
  if (typeof args.location === 'string') rows.push(['Location', args.location])
  if (typeof args.body === 'string') rows.push(['Details', args.body])
  if (typeof args.edge_type === 'string') rows.push(['Relationship', args.edge_type])
  if (typeof args.tag_name === 'string') rows.push(['Tag', args.tag_name])
  return rows.filter((row): row is [string, string] => Boolean(row[1]))
}

type SynixMessageBubbleProps = {
  message: SynixMessage
  isStreaming: boolean
  onApproveToolDraft?: (messageId: string) => void
  onCancelToolDraft?: (messageId: string) => void
}

const SynixMessageBubble = memo(function SynixMessageBubble({
  message,
  isStreaming,
  onApproveToolDraft,
  onCancelToolDraft,
}: SynixMessageBubbleProps) {
  const toolCall = useMemo(() => message.role === 'assistant' ? parseToolPayload(message.content) : null, [message.content, message.role])
  const sources: PageRef[] = useMemo(() => message.role === 'assistant' ? message.sources ?? [] : [], [message.role, message.sources])

  if (toolCall) {
    const reviewEnabled = canReview(toolCall)
    const status = toolCall.result.status ?? 'pending'
    const draft = toolCall.result.review_draft
    const confidence = draft?.confidence
    const dismissing = status === 'approving' && message.review_decision === 'dismissed'
    return (
      <article className="synix-proposal" data-status={status} aria-busy={status === 'approving'} aria-label={`${toolLabel(toolCall.tool)} proposal`}>
        <header>
          <span className="synix-proposal-icon"><Sparkles size={15} aria-hidden="true" /></span>
          <div><small>{status === 'pending' ? 'Review required' : dismissing ? 'Dismissing' : status}</small><h2>{draft?.lld8_category || toolLabel(toolCall.tool)}</h2></div>
          {typeof confidence === 'number' && <span className="synix-confidence">{Math.round(confidence * 100)}%</span>}
        </header>
        <p>{draft?.rationale ?? toolCall.result.message}</p>
        {detailRows(toolCall).length > 0 && <dl>{detailRows(toolCall).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        <footer>
          <span className="synix-proposal-state" role="status">
            {status === 'approved' && <><CheckCircle2 size={14} />Saved</>}
            {status === 'cancelled' && <><X size={14} />Dismissed</>}
            {status === 'failed' && <>{toolCall.result.message}</>}
            {status === 'approving' && <><Clock3 size={14} />{dismissing ? 'Dismissing...' : 'Saving...'}</>}
          </span>
          {draft && <div>
            <button type="button" onClick={() => onCancelToolDraft?.(message.id)} disabled={!reviewEnabled || Boolean(message.review_decision)}>Dismiss</button>
            <button type="button" className="research-primary" onClick={() => onApproveToolDraft?.(message.id)} disabled={!reviewEnabled || Boolean(message.review_action?.blocked_reason)}>{status === 'failed' ? message.review_decision === 'dismissed' ? 'Retry dismissal' : 'Retry save' : 'Accept'}</button>
          </div>}
        </footer>
      </article>
    )
  }

  if (message.role === 'user') return <div className="synix-message is-user"><div>{message.content}</div></div>

  return (
    <article className="synix-message is-assistant" data-streaming={isStreaming || undefined}>
      <div className="synix-assistant-mark"><Sparkles size={14} aria-hidden="true" /></div>
      <div className="synix-message-content">
        <div className="synix-answer" aria-live="polite" aria-atomic="false">{message.content || <span className="synix-thinking">Thinking<span aria-hidden="true">...</span></span>}</div>
        {message.agent_steps && message.agent_steps.length > 0 && <details className="synix-steps"><summary>Work log <span>{message.agent_steps.length}</span></summary><ol>{message.agent_steps.map((step) => <li key={step.id}><span data-status={step.status} /><div><strong>{step.label}</strong><p>{step.detail}</p></div></li>)}</ol></details>}
        {message.planning_context_status === 'unavailable' ? <p className="research-error" role="status">Recorded Calendar snapshot unavailable. This answer does not confirm current availability.</p>
          : message.planning_context ? <SynixCalendarCoverage summary={message.planning_context} />
            : message.calendar_context && <SynixCalendarCoverage context={message.calendar_context} />}
        {sources.length > 0 && <div className="synix-inline-sources"><span>Sources</span><div>{sources.map((source, index) => <CitationPill key={`${source.entity_type}-${source.entity_id}-${source.block_id ?? ''}-${source.occurrence_start ?? ''}`} source={source} index={index + 1} />)}</div></div>}
        {message.latency_ms !== null && <small className="synix-latency">Answered in {(message.latency_ms / 1000).toFixed(1)}s</small>}
      </div>
    </article>
  )
})

export default SynixMessageBubble
