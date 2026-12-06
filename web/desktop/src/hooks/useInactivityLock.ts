import { useEffect, useCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useNavigate, useLocation } from 'react-router-dom'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'

export function useInactivityLock() {
  const autoLockTimeout = useSettingsStore((s) => s.autoLockTimeout)
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const navigate = useNavigate()
  const location = useLocation()

  const handleLock = useCallback(async () => {
    // Only lock if we are authenticated and not already on the login or lock screen
    if (!isAuthenticated || location.pathname === '/login' || location.pathname === '/lock') {
      return
    }

    try {
      await invoke('lock_app')
      useAuthStore.getState().setLocked()
      navigate('/lock', { replace: true })
    } catch {
      // lock failure is non-fatal; user remains authenticated
    }
  }, [isAuthenticated, location.pathname, navigate])

  useEffect(() => {
    if (autoLockTimeout === 0 || !isAuthenticated) {
      return
    }

    let timeoutId: number | ReturnType<typeof setTimeout>
    let lastReset = 0

    const resetTimer = () => {
      const now = Date.now()
      if (now - lastReset < 500) return
      lastReset = now

      clearTimeout(timeoutId)
      // autoLockTimeout is in minutes, convert to milliseconds
      timeoutId = setTimeout(handleLock, autoLockTimeout * 60 * 1000)
    }

    // Initialize the timer
    resetTimer()

    // Events to track
    const events = ['mousemove', 'keydown', 'touchstart', 'scroll', 'click']
    
    events.forEach(event => {
      window.addEventListener(event, resetTimer, { passive: true })
    })

    return () => {
      clearTimeout(timeoutId)
      events.forEach(event => {
        window.removeEventListener(event, resetTimer)
      })
    }
  }, [autoLockTimeout, isAuthenticated, handleLock])
}
