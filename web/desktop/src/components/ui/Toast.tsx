import { useState, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { ToastContext, type ToastType } from './toastContext'
import { useAuthStore } from '../../store/authStore'

interface Toast {
  id: string
  message: string
  type: ToastType
}

function feedbackScope(state: ReturnType<typeof useAuthStore.getState>): string {
  return state.isAuthenticated && !state.isLocked ? state.user?.id ?? 'local' : 'public'
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const scope = useAuthStore(feedbackScope)
  const lease = useMemo(() => ({ scope }), [scope])
  const current = useRef<typeof lease | null>(lease)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())

  useLayoutEffect(() => {
    current.current = lease
    const pending = timers.current
    return () => {
      current.current = null
      for (const timer of pending) clearTimeout(timer)
      pending.clear()
    }
  }, [lease])

  useLayoutEffect(() => useAuthStore.subscribe((next, previous) => {
    if (feedbackScope(next) !== feedbackScope(previous)) setToasts([])
  }), [])

  const toast = useCallback((message: string, type: ToastType = 'info') => {
    const auth = useAuthStore.getState()
    const activeScope = feedbackScope(auth)
    if (current.current !== lease || activeScope !== lease.scope) return
    const id = crypto.randomUUID()
    setToasts((prev) => [...prev, { id, message, type }])

    const timer = setTimeout(() => {
      timers.current.delete(timer)
      if (current.current !== lease) return
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3000)
    timers.current.add(timer)
  }, [lease])

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        role="status"
        aria-live="assertive"
        aria-atomic="true"
        style={{
          position: 'fixed',
          bottom: '24px',
          right: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          zIndex: 9999,
        }}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            style={{
              padding: '12px 24px',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--surface-1)',
              color: 'var(--text-primary)',
              borderLeft: `4px solid ${
                t.type === 'success'
                  ? 'var(--color-success)'
                  : t.type === 'error'
                  ? 'var(--color-danger)'
                  : 'var(--accent)'
              }`,
              boxShadow: 'var(--shadow-card)',
              animation: 'slideIn 0.2s ease-out forwards',
              fontSize: '0.9rem',
              fontWeight: 500,
            }}
          >
            {t.message}
          </div>
        ))}
      </div>
      <style>
        {`
          @keyframes slideIn {
            from { transform: translateX(100%); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
          }
        `}
      </style>
    </ToastContext.Provider>
  )
}
