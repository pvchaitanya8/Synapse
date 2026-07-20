import { useEffect, useState, useCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

interface ModelInfo {
  id: string
  name: string
  filename: string
  size_bytes: number
  status: string
  progress_percent: number | null
  required: boolean
}

interface HardwareInfo {
  cpu_cores: number
  total_ram_mb: number
  gpu_name: string
  vram_mb: number
}

interface DownloadEvent {
  model_id: string
  bytes_downloaded?: number
  bytes_total?: number
  percent?: number
  status: string
}

interface ModelSetupWizardProps {
  onDismiss: () => void
  onReady: () => void
}

export default function ModelSetupWizard({ onDismiss, onReady }: ModelSetupWizardProps) {
  const [models, setModels] = useState<ModelInfo[]>([])
  const [hardware, setHardware] = useState<HardwareInfo | null>(null)
  const [downloadPercent, setDownloadPercent] = useState<number>(0)
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'downloading' | 'complete' | 'error' | 'cancelled'>('idle')

  const loadStatus = useCallback(async () => {
    try {
      const m = await invoke<ModelInfo[]>('check_model_status')
      setModels(m)
      const gemma = m.find((x) => x.id === 'gemma-4')
      if (gemma?.status === 'ready') {
        setDownloadStatus('complete')
      }
    } catch {
      // status check failure; download status remains unchanged
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadStatus()
      void invoke<HardwareInfo>('get_hardware_info').then(setHardware).catch(() => undefined)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadStatus])

  // Listen for download progress events
  useEffect(() => {
    const unlisten = listen<DownloadEvent>('synix://model-download-progress', (event) => {
      const data = event.payload
      if (data.status === 'downloading' && data.percent != null) {
        setDownloadPercent(data.percent)
        setDownloadStatus('downloading')
      } else if (data.status === 'complete') {
        setDownloadPercent(100)
        setDownloadStatus('complete')
        void loadStatus()
      } else if (data.status === 'cancelled') {
        setDownloadStatus('cancelled')
        setDownloadPercent(0)
      }
    })
    return () => { void unlisten.then((fn) => fn()) }
  }, [loadStatus])

  const handleDownload = async () => {
    setDownloadStatus('downloading')
    setDownloadPercent(0)
    try {
      await invoke('start_model_download', { modelId: 'gemma-4' })
    } catch {
      setDownloadStatus('error')
    }
  }

  const handleCancel = async () => {
    try {
      await invoke('cancel_model_download')
    } catch {
      // cancel failure is non-fatal; download may still be in progress
    }
  }

  const gemma = models.find((m) => m.id === 'gemma-4')
  const isReady = gemma?.status === 'ready' || downloadStatus === 'complete'

  return (
    <div
      style={{
        margin: '16px',
        padding: '20px',
        borderRadius: 'var(--radius-lg, 12px)',
        border: '1px solid var(--border-panel)',
        backgroundColor: 'var(--bg-surface-1)',
        boxShadow: 'var(--glow-panel)',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            {isReady ? '✅ AI Ready' : '🧠 AI Setup'}
          </h3>
          <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            {isReady
              ? 'Gemma 4 is downloaded and ready. Enable Synix to unlock AI features.'
              : 'Synapse uses a local AI model for intelligent features. Download is optional.'}
          </p>
        </div>
        {!isReady && (
          <button
            onClick={onDismiss}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: '0.8rem',
              padding: '4px 8px',
            }}
            title="Skip AI — Enter Minimal Mode"
          >
            Skip AI →
          </button>
        )}
      </div>

      {/* Hardware info */}
      {hardware && (
        <div style={{ display: 'flex', gap: '16px', marginBottom: '16px', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
          <span>💻 {hardware.cpu_cores} CPU cores</span>
          <span>🧮 {(hardware.total_ram_mb / 1024).toFixed(1)} GB RAM</span>
          <span>🎮 {hardware.gpu_name}</span>
        </div>
      )}

      {/* Model card */}
      {gemma && !isReady && (
        <div
          style={{
            padding: '14px',
            borderRadius: 'var(--radius-md, 8px)',
            backgroundColor: 'var(--bg-surface-2)',
            border: '1px solid var(--border-panel)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <div>
              <span style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--text-primary)' }}>{gemma.name}</span>
              <span style={{ marginLeft: '8px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                {(gemma.size_bytes / (1024 * 1024 * 1024)).toFixed(1)} GB
              </span>
            </div>
            <span style={{
              fontSize: '0.68rem',
              padding: '2px 8px',
              borderRadius: '10px',
              backgroundColor: gemma.status === 'ready' ? 'color-mix(in srgb, var(--accent-blue-bright) 15%, transparent)' : 'var(--bg-surface-3)',
              color: gemma.status === 'ready' ? 'var(--accent-blue-bright)' : 'var(--text-muted)',
            }}>
              {gemma.status === 'downloading' ? `${downloadPercent.toFixed(1)}%` : gemma.status.toUpperCase()}
            </span>
          </div>

          {/* Progress bar (only during download) */}
          {downloadStatus === 'downloading' && (
            <div style={{ marginBottom: '10px' }}>
              <div
                style={{
                  width: '100%',
                  height: '6px',
                  borderRadius: '3px',
                  backgroundColor: 'var(--bg-surface-3)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${downloadPercent}%`,
                    height: '100%',
                    borderRadius: '3px',
                    backgroundColor: 'var(--accent-blue-bright)',
                    transition: 'width 0.3s ease',
                  }}
                />
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div style={{ display: 'flex', gap: '8px' }}>
            {downloadStatus === 'idle' || downloadStatus === 'cancelled' ? (
              <button
                onClick={() => void handleDownload()}
                style={{
                  padding: '6px 16px',
                  borderRadius: 'var(--radius-sm, 6px)',
                  backgroundColor: 'var(--accent-blue-bright)',
                  color: 'var(--text-on-accent)',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'background-color 0.15s ease',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'var(--accent-blue-mid)' }}
                onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'var(--accent-blue-bright)' }}
              >
                Download Now
              </button>
            ) : downloadStatus === 'downloading' ? (
              <button
                onClick={() => void handleCancel()}
                style={{
                  padding: '6px 16px',
                  borderRadius: 'var(--radius-sm, 6px)',
                  backgroundColor: 'var(--bg-surface-3)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-panel)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Ready state */}
      {isReady && (
        <button
          onClick={onReady}
          style={{
            padding: '8px 20px',
            borderRadius: 'var(--radius-sm, 6px)',
            backgroundColor: 'var(--accent-blue-bright)',
            color: 'var(--text-on-accent)',
            border: 'none',
            fontSize: '0.85rem',
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'background-color 0.15s ease',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'var(--accent-blue-mid)' }}
          onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'var(--accent-blue-bright)' }}
        >
          Enable Synix AI →
        </button>
      )}
    </div>
  )
}
