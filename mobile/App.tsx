import React, { useEffect } from 'react'
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native'
import { NavigationContainer } from '@react-navigation/native'
import { useAuthStore } from './src/store/authStore'
import { useOnboardingStore } from './src/store/onboardingStore'
import { useSettingsStore } from './src/store/settingsStore'
import { useBiometricLock } from './src/hooks/useBiometricLock'
import LoginScreen from './src/screens/LoginScreen'
import OnboardingScreen from './src/screens/OnboardingScreen'
import AppNavigator from './src/navigation/AppNavigator'
import { registerForPushNotifications } from './src/notifications/setup'
import * as Notifications from 'expo-notifications'
import { getMobileThemeAccentColor } from './src/constants/colors'

// Biometric lock screen
function LockScreen() {
  const { authenticate } = useBiometricLock()
  const themeAccent = useSettingsStore((s) => s.themeAccent)
  const accentColor = getMobileThemeAccentColor(themeAccent)

  useEffect(() => {
    void authenticate()
  }, [])

  return (
    <View style={styles.center}>
      <Text style={styles.text}>🔒 Locked</Text>
      <Text
        style={[styles.link, { color: accentColor }]}
        onPress={() => void authenticate()}
      >
        Tap to unlock
      </Text>
    </View>
  )
}

export default function App() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const isAuthLoading = useAuthStore((s) => s.isAuthLoading)
  const isLocked = useAuthStore((s) => s.isLocked)
  const checkAuthOnLaunch = useAuthStore((s) => s.checkAuthOnLaunch)
  const themeAccent = useSettingsStore((s) => s.themeAccent)

  const isOnboardingComplete = useOnboardingStore((s) => s.isOnboardingComplete)
  const isCheckingStatus = useOnboardingStore((s) => s.isCheckingStatus)
  const checkOnboardingStatus = useOnboardingStore((s) => s.checkOnboardingStatus)
  const accentColor = getMobileThemeAccentColor(themeAccent)

  useEffect(() => {
    void checkAuthOnLaunch()
  }, [])

  // Check onboarding status after authentication and unlock
  useEffect(() => {
    if (isAuthenticated && !isLocked) {
      void checkOnboardingStatus()
    }
  }, [isAuthenticated, isLocked, checkOnboardingStatus])

  // Register push notifications after auth
  useEffect(() => {
    if (isAuthenticated && !isLocked) {
      void registerForPushNotifications()
    }
  }, [isAuthenticated, isLocked])

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener(() => {})
    return () => subscription.remove()
  }, [])

  if (isAuthLoading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={accentColor} />
      </View>
    )
  }

  if (!isAuthenticated) {
    return <LoginScreen />
  }

  if (isLocked) {
    return <LockScreen />
  }

  // Onboarding gate: show onboarding if not complete
  if (isCheckingStatus) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={accentColor} />
        <Text style={styles.loadingText}>Setting up your workspace...</Text>
      </View>
    )
  }

  if (!isOnboardingComplete) {
    return <OnboardingScreen />
  }

  return (
    <NavigationContainer>
      <AppNavigator />
    </NavigationContainer>
  )
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0d0f12',
    gap: 12,
  },
  text: {
    color: '#e8eaed',
    fontSize: 18,
    marginBottom: 16,
  },
  link: {
    color: '#6f7cf7',
    fontSize: 16,
  },
  loadingText: {
    color: '#8b8f96',
    fontSize: 14,
  },
})
