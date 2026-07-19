import { useState, type ReactNode, useCallback } from 'react'
import { ToastContext, type ToastType } from './toastContext'

interface Toast {
  id: string
  message: string
  type: ToastType
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const toast = useCallback((message: string, type: ToastType = 'info') => {
    const id = Math.random().toString(36).substr(2, 9)
    setToasts((prev) => [...prev, { id, message, type }])
    
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3000)
  }, [])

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
