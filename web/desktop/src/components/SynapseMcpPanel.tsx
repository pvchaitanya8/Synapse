import { useState, useEffect } from 'react'
import { useMcpServerStore } from '../store/mcpServerStore'

export default function SynapseMcpPanel() {
  const enabled = useMcpServerStore((state) => state.enabled)
  const port = useMcpServerStore((state) => state.port)
  const apiKey = useMcpServerStore((state) => state.apiKey)
  const status = useMcpServerStore((state) => state.status)
  const statusNote = useMcpServerStore((state) => state.statusNote)
  const connectedAgents = useMcpServerStore((state) => state.connectedAgents)
  const setEnabled = useMcpServerStore((state) => state.setEnabled)
  const setPort = useMcpServerStore((state) => state.setPort)
  const regenerateApiKey = useMcpServerStore((state) => state.regenerateApiKey)
  const loadStatus = useMcpServerStore((state) => state.loadStatus)
  const [showApiKey, setShowApiKey] = useState(false)
  const [isToggling, setIsToggling] = useState(false)

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const handleToggle = async (newValue: boolean) => {
    setIsToggling(true)
    await setEnabled(newValue)
    setIsToggling(false)
  }

  const handleCopy = () => {
    const json = `{
  "mcpServers": {
    "synapse": {
      "url": "http://localhost:${port}/mcp",
      "apiKey": "${apiKey}"
    }
  }
}`
    navigator.clipboard.writeText(json)
  }

  return (
    <div style={{
      border: '1px solid var(--border-panel)',
      borderRadius: 'var(--radius-md)',
      backgroundColor: 'var(--bg-surface-1)',
      color: 'var(--text-primary)',
      fontFamily: 'var(--font-ui)',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden'
    }}>
      <div style={{ padding: '16px', borderBottom: '1px solid var(--border-panel)' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>Expose Synapse as MCP Server</h3>
        <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          Let Claude Desktop, Cursor, or Cline use your data
        </p>
      </div>

      <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: '0.9rem' }}>Enable MCP Server</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.85rem', color: enabled ? 'var(--accent-blue-bright)' : 'var(--text-muted)', fontWeight: 600 }}>
              {enabled ? 'ON' : 'OFF'}
            </span>
            <button
              onClick={() => { if (!isToggling) handleToggle(!enabled) }}
              disabled={isToggling}
              aria-label={enabled ? 'Disable MCP server' : 'Enable MCP server'}
              style={{
                position: 'relative',
                width: '44px',
                height: '24px',
                borderRadius: '12px',
                backgroundColor: enabled ? 'var(--accent-blue-bright)' : 'var(--bg-surface-3)',
                border: 'none',
                cursor: isToggling ? 'not-allowed' : 'pointer',
                transition: 'background-color 0.2s ease',
                flexShrink: 0,
                opacity: isToggling ? 0.7 : 1,
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: '3px',
                  left: enabled ? '23px' : '3px',
                  width: '18px',
                  height: '18px',
                  borderRadius: '50%',
                  backgroundColor: 'white',
                  transition: 'left 0.2s ease',
                  boxShadow: '0 1px 3px color-mix(in srgb, var(--bg-void) 40%, transparent)',
                }}
              />
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '0.9rem' }}>Port</span>
          <input
            type="number"
            value={port}
            onChange={(e) => setPort(parseInt(e.target.value) || 4242)}
            disabled={status === 'running'}
            style={{
              padding: '6px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-input)',
              backgroundColor: 'var(--bg-surface-2)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.85rem',
              width: '120px',
              opacity: status === 'running' ? 0.5 : 1
            }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr auto', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '0.9rem' }}>API Key</span>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <span style={{
              padding: '6px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-input)',
              backgroundColor: 'var(--bg-surface-2)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.85rem',
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              minWidth: '280px'
            }}>
              {showApiKey ? apiKey : '●●●●●●●●●●●●'}
              <button
                onClick={() => setShowApiKey(!showApiKey)}
                aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                style={{
                  background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '0 4px', fontSize: '0.8rem'
                }}
              >
                {showApiKey ? 'Hide' : 'Show'}
              </button>
            </span>
          </div>
          <button
            onClick={regenerateApiKey}
            disabled={status === 'running'}
            aria-label="Regenerate API key"
            style={{
              padding: '6px 12px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: 'var(--bg-surface-2)',
              border: '1px solid var(--border-panel)',
              color: 'var(--text-primary)',
              fontSize: '0.85rem',
              cursor: status === 'running' ? 'not-allowed' : 'pointer',
              opacity: status === 'running' ? 0.5 : 1
            }}
          >
            ↻ Regenerate
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.9rem', marginTop: '4px' }}>
          <span>Status:</span>
          {status === 'running' ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--color-success)' }}>
              🟢 Running on localhost:{port}
            </span>
          ) : status === 'error' ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--color-danger)' }}>
              🔴 {statusNote || 'Server error'}
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)' }}>
              🔴 Server offline
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '4px' }}>
          <span style={{ fontSize: '0.9rem' }}>Connected agents (last 24h):</span>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', backgroundColor: 'var(--bg-surface-2)', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-panel)' }}>
            {connectedAgents.length > 0 ? (
              connectedAgents.map((a, i) => (
                <div key={i}>{a.name} — last seen {a.last_seen}</div>
              ))
            ) : (
              'None'
            )}
          </div>
        </div>

        <hr style={{ border: 'none', borderTop: '1px solid var(--border-panel)', margin: '8px 0' }} />

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>Quick Setup — Claude Desktop</span>
            <button
              onClick={handleCopy}
              aria-label="Copy MCP configuration JSON"
              style={{
                padding: '4px 8px',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-surface-2)',
                border: '1px solid var(--border-panel)',
                color: 'var(--text-primary)',
                fontSize: '0.75rem',
                cursor: 'pointer'
              }}
            >
              Copy JSON
            </button>
          </div>
          <pre style={{
            margin: 0,
            padding: '12px',
            backgroundColor: 'var(--bg-void)',
            border: '1px solid var(--border-panel)',
            borderRadius: 'var(--radius-sm)',
            fontFamily: 'var(--font-mono)',
            fontSize: '0.8rem',
            color: 'var(--text-secondary)',
            overflowX: 'auto'
          }}>
{`{
  "mcpServers": {
    "synapse": {
      "url": "http://localhost:${port}/mcp",
      "apiKey": "${apiKey}"
    }
  }
}`}
          </pre>
        </div>

        <div style={{
          padding: '10px 12px',
          border: '1px solid var(--color-warning)',
          backgroundColor: 'color-mix(in srgb, var(--color-warning) 8%, var(--bg-surface-2))',
          borderRadius: 'var(--radius-sm)',
          color: 'var(--color-warning)',
          fontSize: '0.85rem',
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}>
          ⚠ Local vault data is never exposed via MCP
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '4px' }}>
          <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>Available tools:</span>
          <ul style={{
            margin: 0,
            padding: '0 0 0 20px',
            fontSize: '0.85rem',
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-mono)'
          }}>
            <li style={{ marginBottom: '4px' }}>search_pages(query, vault_id)</li>
            <li style={{ marginBottom: '4px' }}>create_quest(title, priority?, due_date?, notes?, vault_id)</li>
            <li style={{ marginBottom: '4px' }}>create_time_block(title, start_time, end_time, color?, vault_id)</li>
            <li style={{ marginBottom: '4px' }}>create_calendar_event(title, start_time, end_time, location?, description?, vault_id)</li>
            <li>add_tag(entity_id, entity_type, tag_name, vault_id)</li>
          </ul>
        </div>
      </div>
    </div>
  )
}
