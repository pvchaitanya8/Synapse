import React, { useEffect, useRef } from 'react'
import { useSynixStore } from '../store/synixStore'

// ═══════════════════════════════════════════════════════════════════════
// VoiceTranscriptionPanel — Real-time transcription display
// Subscribes to the synixStore for partial/final transcription text.
// Partial text renders in --text-muted; final text in --text-primary.
// Shows an "Insert into chat" button once transcription is finalized.
// ═══════════════════════════════════════════════════════════════════════

interface VoiceTranscriptionPanelProps {
  onInsertTranscription: (text: string) => void
  className?: string
}

type VoiceTranscriptionState = 'idle' | 'partial' | 'final'

function getTranscriptionState(
  partialTranscription: string,
  finalTranscription: string,
  isTranscribing: boolean,
): VoiceTranscriptionState {
  if (finalTranscription) return 'final'
  if (isTranscribing || partialTranscription) return 'partial'
  return 'idle'
}

function VoiceTranscriptionPanelComponent({
  onInsertTranscription,
  className = '',
}: VoiceTranscriptionPanelProps) {
  const partialTranscription = useSynixStore((s) => s.partialTranscription)
  const finalTranscription = useSynixStore((s) => s.finalTranscription)
  const isTranscribing = useSynixStore((s) => s.isTranscribing)
  const scrollRef = useRef<HTMLDivElement>(null)

  const state = getTranscriptionState(partialTranscription, finalTranscription, isTranscribing)

  // Auto-scroll to latest text
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [partialTranscription, finalTranscription])

  if (state === 'idle') return null

  return (
    <div
      className={`flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] p-3 ${className}`}
      role="status"
      aria-live="polite"
      aria-label="Voice transcription"
    >
      {/* Header */}
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-2 w-2 rounded-full"
          style={{
            background: state === 'final'
              ? 'var(--color-success)'
              : 'var(--accent-blue-bright)',
            animation: state === 'partial' ? 'pulse-ring 1.5s ease-out infinite' : 'none',
          }}
        />
        <span
          className="text-xs font-medium"
          style={{
            fontFamily: 'var(--font-ui)',
            color: state === 'final' ? 'var(--color-success)' : 'var(--text-secondary)',
          }}
        >
          {state === 'partial' ? 'Transcribing…' : 'Transcription Complete'}
        </span>
      </div>

      {/* Transcription text */}
      <div
        ref={scrollRef}
        className="max-h-24 overflow-y-auto text-sm leading-relaxed"
        style={{ fontFamily: 'var(--font-ui)' }}
      >
        {state === 'partial' && (
          <span style={{ color: 'var(--text-muted)' }}>
            {partialTranscription || '…'}
          </span>
        )}
        {state === 'final' && (
          <span style={{ color: 'var(--text-primary)' }}>
            {finalTranscription}
          </span>
        )}
      </div>

      {/* Insert button — only shown when transcription is finalized */}
      {state === 'final' && finalTranscription.trim() && (
        <button
          onClick={() => onInsertTranscription(finalTranscription.trim())}
          className="self-end rounded-[var(--radius-pill)] border border-[var(--accent-blue-bright)] bg-[color-mix(in_srgb,var(--accent-blue-bright)_15%,transparent)] px-3 py-1.5 text-xs font-medium transition-all hover:bg-[color-mix(in_srgb,var(--accent-blue-bright)_25%,transparent)]"
          style={{
            color: 'var(--accent-blue-bright)',
            fontFamily: 'var(--font-ui)',
          }}
        >
          ↗ Insert into chat
        </button>
      )}
    </div>
  )
}

const VoiceTranscriptionPanel = React.memo(VoiceTranscriptionPanelComponent)
export default VoiceTranscriptionPanel
