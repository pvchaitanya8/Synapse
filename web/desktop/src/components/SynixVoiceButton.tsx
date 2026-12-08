import { memo, useCallback } from 'react'
import { useSynixStore } from '../store/synixStore'

interface SynixVoiceButtonProps {
  onInsertTranscription: (text: string) => void
  compact?: boolean
}

function MicUnavailableIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <path d="M12 19v3" />
      <path d="M8 22h8" />
      <path d="M4 4l16 16" />
    </svg>
  )
}

function SynixVoiceButtonComponent({ compact = false }: SynixVoiceButtonProps) {
  const voiceError = useSynixStore((s) => s.voiceError)
  const voiceUnavailableReason = useSynixStore((s) => s.voiceUnavailableReason)
  const startVoiceCapture = useSynixStore((s) => s.startVoiceCapture)

  const notifyUnavailable = useCallback(() => {
    void startVoiceCapture()
  }, [startVoiceCapture])

  if (compact) {
    return (
      <button
        type="button"
        disabled
        aria-label={voiceUnavailableReason}
        title={voiceUnavailableReason}
        className="flex h-10 w-10 cursor-not-allowed items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] text-[var(--text-muted)] opacity-60"
      >
        <MicUnavailableIcon size={20} />
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-3 rounded-[var(--radius-sm)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-4">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={notifyUnavailable}
          aria-disabled="true"
          aria-label={voiceUnavailableReason}
          title={voiceUnavailableReason}
          className="flex h-12 w-12 items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-secondary)]"
        >
          <MicUnavailableIcon />
        </button>
        <div>
          <div className="text-sm font-semibold text-[var(--text-primary)]">Voice unavailable</div>
          <div className="text-xs leading-5 text-[var(--text-secondary)]">{voiceUnavailableReason}</div>
        </div>
      </div>

      {voiceError && (
        <div className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-3 py-2 text-xs text-[var(--color-danger)]">
          {voiceError}
        </div>
      )}
    </div>
  )
}

const SynixVoiceButton = memo(SynixVoiceButtonComponent)
export default SynixVoiceButton
