import { useState } from 'react'
import { useAuthStore } from '../store/authStore'
import { SynapseMarkIcon } from '../components/icons'

export default function LoginScreen() {
  const startGoogleOAuth = useAuthStore((state) => state.startGoogleOAuth)
  const [isConnecting, setIsConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleLogin = async () => {
    setIsConnecting(true)
    setError(null)
    try {
      await startGoogleOAuth()
    } catch (e) {
      if (e instanceof Error) {
        setError(e.message)
      } else if (typeof e === 'string') {
        setError(e)
      } else {
        setError(`OAuth failed: ${JSON.stringify(e)}`)
      }
    } finally {
      setIsConnecting(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top,_var(--accent-surface),_var(--surface-0)_58%)] p-4">
      <section className="w-full max-w-md rounded-[var(--radius-xl)] border border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--surface-1)_84%,transparent)] p-8 text-center shadow-[0_24px_60px_-36px_var(--surface-0)] backdrop-blur">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-[var(--text-muted)]">
          Secure Workspace
        </p>
        <h1 className="flex items-center justify-center gap-2 text-3xl font-bold text-[var(--accent)]">
          <SynapseMarkIcon size={30} />
          <span>Synapse</span>
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">Your second brain</p>
        <div className="mt-8 flex flex-col gap-3">
          <button
            type="button"
            onClick={handleLogin}
            disabled={isConnecting}
            className="inline-flex w-full items-center justify-center rounded-[var(--radius-md)] border border-transparent bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors transition-transform duration-150 hover:bg-[var(--accent-hover)] active:scale-[0.98] active:bg-[var(--accent-muted)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className={isConnecting ? 'animate-pulse' : ''}>
              {isConnecting ? 'Connecting...' : 'Sign in with Google'}
            </span>
          </button>
          
          <button
            type="button"
            onClick={() => useAuthStore.getState().skipLoginLocalDev()}
            className="inline-flex w-full items-center justify-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-1)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] transition-colors transition-transform duration-150 hover:bg-[var(--surface-2)] active:scale-[0.98]"
          >
            Skip Login (Local QA)
          </button>
        </div>
        {error ? (
          <p className="mt-4 rounded-full bg-[var(--danger-surface)] px-3 py-1.5 text-sm font-medium text-[var(--danger)]">
            {error}
          </p>
        ) : null}
      </section>
    </main>
  )
}
