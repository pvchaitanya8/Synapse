import { useEffect, useRef } from 'react'
import { AppState, AppStateStatus } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { useAuthStore } from '../store/authStore'

export function useBiometricLock() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const isLocked = useAuthStore((s) => s.isLocked)
  const setUnlocked = useAuthStore((s) => s.setUnlocked)
  const setLocked = useAuthStore((s) => s.setLocked)
  const appState = useRef(AppState.currentState)

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState: AppStateStatus) => {
      // Lock when going to background
      if (appState.current === 'active' && nextAppState.match(/inactive|background/)) {
        if (isAuthenticated) {
          setLocked()
        }
      }
      appState.current = nextAppState
    })

    return () => subscription.remove()
  }, [isAuthenticated, setLocked])

  const authenticate = async (): Promise<boolean> => {
    const hasHardware = await LocalAuthentication.hasHardwareAsync()
    const isEnrolled = await LocalAuthentication.isEnrolledAsync()

    if (!hasHardware || !isEnrolled) {
      // No biometrics available — skip lock
      setUnlocked()
      return true
    }

    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Unlock Synapse',
      fallbackLabel: 'Use passcode',
      cancelLabel: 'Cancel',
    })

    if (result.success) {
      setUnlocked()
      return true
    }

    return false
  }

  return { isLocked, authenticate }
}
