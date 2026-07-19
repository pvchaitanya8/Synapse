import * as Notifications from 'expo-notifications'
import * as Device from 'expo-device'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { api } from '../api/client'
import { mmkvCache } from '../cache/mmkvCache'

// Configure notification handler for foreground
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

/**
 * Request permission and get the Expo push token.
 * Registers the token with the backend.
 */
export async function registerForPushNotifications(): Promise<string | null> {
  if (!Device.isDevice) {
    return null
  }

  // Request permission
  const { status: existingStatus } = await Notifications.getPermissionsAsync()
  let finalStatus = existingStatus
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync()
    finalStatus = status
  }
  if (finalStatus !== 'granted') {
    return null
  }

  // Get Expo push token
  const tokenData = await Notifications.getExpoPushTokenAsync({
    projectId: Constants.expoConfig?.extra?.eas?.projectId ?? '',
  })
  const token = tokenData.data

  // Android notification channel
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Default',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
    })
  }

  // Register with backend
  try {
    await api.post('/users/push-token', {
      token,
      device_name: Device.deviceName ?? undefined,
      platform: Platform.OS,
    })
    mmkvCache.set('push:token', token)
  } catch {
    // token registration failure is non-fatal; notifications may not work until next session
  }

  return token
}

/**
 * Unregister push token from backend (call on logout).
 */
export async function unregisterPushToken(token: string): Promise<void> {
  try {
    await api.delete('/users/push-token', { params: { token } })
  } catch {
    // unregister failure is non-fatal; token will expire naturally
  }
}
