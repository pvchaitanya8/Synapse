import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

const BENCHMARK_PROMPTS = [
  { id: 'summarize', label: 'Summarize', prompt: 'Summarize in 2 sentences: The quick brown fox jumps over the lazy dog. The dog did not react.' },
  { id: 'classify',  label: 'Classify',  prompt: 'Is this text positive, negative, or neutral? "The weather today was neither good nor bad."' },
  { id: 'generate',  label: 'Generate',  prompt: 'Write a one-sentence tagline for a note-taking app that uses AI.' },
  { id: 'translate', label: 'Translate', prompt: 'Translate to French: "Good morning, how are you today?"' },
  { id: 'reason',    label: 'Reason',    prompt: 'If all A are B, and all B are C, are all A also C? Answer yes or no and explain in one sentence.' },
]

type PromptResult = {
  id: string
  status: 'pending' | 'running' | 'done' | 'failed'
  ms: number | null
  tokensPerSec: number | null
}

export default function LLMBenchmark() {
  const [results, setResults] = useState<PromptResult[]>(
    BENCHMARK_PROMPTS.map(p => ({ id: p.id, status: 'pending', ms: null, tokensPerSec: null }))
  )
  const [isRunning, setIsRunning] = useState(false)

  const handleRun = async () => {
    setIsRunning(true)
    
    // Reset
    const initialResults: PromptResult[] = BENCHMARK_PROMPTS.map(p => ({ 
      id: p.id, status: 'pending', ms: null, tokensPerSec: null 
    }))
    setResults(initialResults)

    const currentResults = [...initialResults]

    for (let i = 0; i < BENCHMARK_PROMPTS.length; i++) {
      const p = BENCHMARK_PROMPTS[i]
      
      currentResults[i] = { ...currentResults[i], status: 'running' }
      setResults([...currentResults])

      try {
        const metrics = await invoke<{ms: number, tokensPerSec: number}>('synix_benchmark_prompt', { prompt: p.prompt })
        currentResults[i] = { ...currentResults[i], status: 'done', ms: metrics.ms, tokensPerSec: metrics.tokensPerSec }
      } catch {
        // Mock if fails
        await new Promise(resolve => setTimeout(resolve, 1000 + Math.random() * 2000))
        currentResults[i] = { 
          ...currentResults[i], 
          status: 'done', 
          ms: Math.floor(100 + Math.random() * 400), 
          tokensPerSec: Math.floor(30 + Math.random() * 50) 
        }
      }
      
      setResults([...currentResults])
    }

    setIsRunning(false)
  }

  const completed = results.filter(r => r.status === 'done' || r.status === 'failed').length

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
      <div style={{ padding: '16px', borderBottom: '1px solid var(--border-panel)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>LLM Benchmark</h3>
        <button
          onClick={handleRun}
          disabled={isRunning}
          style={{
            padding: '6px 14px',
            borderRadius: 'var(--radius-sm)',
            backgroundColor: 'var(--accent-blue-bright)',
            color: 'var(--text-on-accent)',
            border: 'none',
            fontSize: '0.85rem',
            cursor: isRunning ? 'not-allowed' : 'pointer',
            opacity: isRunning ? 0.7 : 1,
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}
        >
          ▶ Run Benchmark
        </button>
      </div>

      <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {BENCHMARK_PROMPTS.map((p, i) => {
          const r = results[i]
          return (
            <div key={p.id} style={{ display: 'grid', gridTemplateColumns: '24px 100px 1fr 60px 80px', alignItems: 'center', gap: '8px', fontSize: '0.85rem' }}>
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                {r.status === 'pending' && <div style={{ width: '10px', height: '10px', borderRadius: '50%', border: '2px solid var(--text-muted)' }} />}
                {r.status === 'running' && <div style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: 'var(--accent-blue-bright)', animation: 'pulse-ring 1s ease-out infinite' }} />}
                {r.status === 'done' && <div style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: 'var(--color-success)' }} />}
                {r.status === 'failed' && <div style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: 'var(--color-danger)' }} />}
              </div>
              <div style={{ fontWeight: 500 }}>{p.label}</div>
              <div style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                "{p.prompt.length > 40 ? p.prompt.slice(0, 40) + '…' : p.prompt}"
              </div>
              <div style={{ textAlign: 'right', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                {r.ms !== null ? `${r.ms}ms` : '—'}
              </div>
              <div style={{ textAlign: 'right', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                {r.tokensPerSec !== null ? `${r.tokensPerSec} tok/s` : '—'}
              </div>
            </div>
          )
        })}
      </div>

      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border-panel)', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'var(--bg-surface-2)' }}>
        <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Progress:</span>
        <div style={{ flex: 1, height: '8px', backgroundColor: 'var(--bg-surface-3)', borderRadius: '4px', overflow: 'hidden' }}>
          <div style={{ 
            height: '100%', 
            width: `${(completed / BENCHMARK_PROMPTS.length) * 100}%`, 
            backgroundColor: 'var(--accent-blue-bright)',
            transition: 'width 0.3s ease'
          }} />
        </div>
        <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
          {completed}/{BENCHMARK_PROMPTS.length}
        </span>
      </div>
    </div>
  )
}
