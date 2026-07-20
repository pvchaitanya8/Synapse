import React, { useMemo } from 'react'
import type { SynixMessage, PageRef, SynixToolCallPayload } from '../types/synix'
import { parseToolPayload } from '../store/synixStore'
import CitationPill from './CitationPill'

function toolLabel(tool: string): string {
  return tool
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function canReview(toolCall: SynixToolCallPayload): boolean {
  return Boolean(toolCall.result.review_draft) && ['pending', 'failed'].includes(toolCall.result.status ?? 'pending')
}

type SynixMessageBubbleProps = {
  message: SynixMessage
  isStreaming: boolean
  onApproveToolDraft?: (messageId: string) => void
  onCancelToolDraft?: (messageId: string) => void
}

const detailTextStyle: React.CSSProperties = {
  fontSize: '0.72rem',
  color: 'var(--text-muted)',
  whiteSpace: 'pre-wrap',
}

const SynixMessageBubble = React.memo(function SynixMessageBubble({
  message,
  isStreaming,
  onApproveToolDraft,
  onCancelToolDraft,
}: SynixMessageBubbleProps) {
  const toolCall = useMemo(
    () => (message.role === 'assistant' ? parseToolPayload(message.content) : null),
    [message.role, message.content],
  )

  const sources: PageRef[] = useMemo(
    () => (message.role === 'assistant' && message.sources ? message.sources : []),
    [message.role, message.sources],
  )

  const hasSources = sources.length > 0

  if (toolCall) {
    const reviewEnabled = canReview(toolCall)
    const statusLabel = toolCall.result.status === 'pending' ? 'Review required' : toolCall.result.status ?? 'executed'
    const isActionDisabled = !reviewEnabled

    return (
      <div className={`flex w-full ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
        <div
          style={{
            maxWidth: '85%',
            borderRadius: 'var(--radius-lg, 12px)',
            borderTopLeftRadius: '4px',
            border: '1px solid var(--border-panel)',
            backgroundColor: 'var(--bg-surface-2)',
            padding: '12px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                {statusLabel}
              </span>
              <span style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                {toolLabel(toolCall.tool)}
              </span>
            </div>
            <span
              style={{
                borderRadius: 'var(--radius-pill)',
                border: '1px solid var(--border-input)',
                padding: '2px 8px',
                fontSize: '0.68rem',
                color: toolCall.result.success ? 'var(--success)' : 'var(--danger)',
              }}
            >
              {toolCall.result.success ? 'Ready' : 'Stopped'}
            </span>
          </div>

          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{toolCall.result.message}</div>

          {toolCall.tool === 'create_quest' && (
            <div style={detailTextStyle}>
              Title: {String(toolCall.args.title ?? '')}
              {Boolean(toolCall.args.due_date) && `\nDue: ${String(toolCall.args.due_date)}`}
              {Boolean(toolCall.args.priority) && toolCall.args.priority !== 'none' && `\nPriority: ${String(toolCall.args.priority)}`}
            </div>
          )}

          {toolCall.tool === 'create_time_block' && (
            <div style={detailTextStyle}>
              Title: {String(toolCall.args.title ?? '')}
              {`\nStart: ${String(toolCall.args.start_time ?? '')}`}
              {`\nEnd: ${String(toolCall.args.end_time ?? '')}`}
            </div>
          )}

          {toolCall.tool === 'create_calendar_event' && (
            <div style={detailTextStyle}>
              Title: {String(toolCall.args.title ?? '')}
              {`\nStart: ${String(toolCall.args.start_time ?? '')}`}
              {`\nEnd: ${String(toolCall.args.end_time ?? '')}`}
              {Boolean(toolCall.args.location) && `\nLocation: ${String(toolCall.args.location)}`}
            </div>
          )}

          {toolCall.tool === 'search_pages' && <div style={detailTextStyle}>{toolCall.result.message}</div>}
          {['search_quests', 'search_captures', 'search_calendar', 'search_knowledge_graph'].includes(toolCall.tool) && (
            <div style={detailTextStyle}>{toolCall.result.message}</div>
          )}

          {toolCall.tool === 'add_tag' && (
            <div style={detailTextStyle}>
              Tag: {String(toolCall.args.tag_name ?? '')}
              {`\nTarget: ${String(toolCall.args.entity_type ?? '')} ${String(toolCall.args.entity_id ?? '')}`}
            </div>
          )}

          {toolCall.tool === 'create_capture' && (
            <div style={detailTextStyle}>
              Title: {String(toolCall.args.title ?? '')}
              {Boolean(toolCall.args.body) && `\nBody: ${String(toolCall.args.body)}`}
            </div>
          )}

          {toolCall.tool === 'create_knowledge_graph_link' && (
            <div style={detailTextStyle}>
              Source: {String(toolCall.args.source_entity_type ?? '')} {String(toolCall.args.source_entity_id ?? '')}
              {`\nTarget: ${String(toolCall.args.target_entity_type ?? '')} ${String(toolCall.args.target_entity_id ?? '')}`}
              {`\nType: ${String(toolCall.args.edge_type ?? 'related_to')}`}
            </div>
          )}

          {toolCall.result.review_draft && (
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '2px' }}>
              <button
                type="button"
                onClick={() => onCancelToolDraft?.(message.id)}
                disabled={isActionDisabled}
                style={{
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-input)',
                  backgroundColor: 'var(--bg-surface-1)',
                  color: 'var(--text-secondary)',
                  padding: '6px 10px',
                  fontSize: '0.75rem',
                  opacity: isActionDisabled ? 0.5 : 1,
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => onApproveToolDraft?.(message.id)}
                disabled={isActionDisabled}
                style={{
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--accent-blue-bright)',
                  backgroundColor: 'var(--accent-blue-bright)',
                  color: 'var(--text-on-accent)',
                  padding: '6px 10px',
                  fontSize: '0.75rem',
                  opacity: isActionDisabled ? 0.5 : 1,
                }}
              >
                Save
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-[var(--radius-lg)] rounded-tr-[4px] bg-[var(--bg-surface-3)] px-4 py-2.5 text-sm text-[var(--text-primary)] whitespace-pre-wrap">
          {message.content}
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="flex justify-start">
        <div
          aria-live="polite"
          aria-atomic="false"
          className={`max-w-[80%] rounded-[var(--radius-lg)] rounded-tl-[4px] bg-[var(--accent-blue-bright)] px-4 py-2.5 text-sm text-[var(--text-primary)] whitespace-pre-wrap${
            isStreaming && !message.content ? ' opacity-70' : ''
          }`}
        >
          {message.content || '...'}
        </div>
      </div>

      {message.agent_steps && message.agent_steps.length > 0 && (
        <details className="mt-3 max-w-[80%] rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-secondary)]">
          <summary className="cursor-pointer font-mono text-xs uppercase tracking-[0.08em] text-[var(--text-muted)]">
            Agent steps
          </summary>
          <div className="mt-3 flex flex-col gap-2">
            {message.agent_steps.map((step) => (
              <div key={step.id} className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-semibold text-[var(--text-primary)]">{step.label}</span>
                  <span className="rounded-[var(--radius-pill)] border border-[var(--border-input)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
                    {step.status}
                  </span>
                </div>
                <p className="mt-1 leading-5">{step.detail}</p>
              </div>
            ))}
          </div>
        </details>
      )}

      {hasSources && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            marginTop: '8px',
            paddingLeft: '4px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '0.7rem',
                fontWeight: 500,
                color: 'var(--text-muted)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              Sources
            </span>
            <div
              style={{
                flex: 1,
                height: '1px',
                backgroundColor: 'var(--text-muted)',
                opacity: 0.3,
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {sources.map((source, i) => (
              <CitationPill key={`${source.entity_type}-${source.entity_id}-${source.block_id ?? source.page_id}`} source={source} index={i + 1} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
})

export default SynixMessageBubble
