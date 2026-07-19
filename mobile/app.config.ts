import { ExpoConfig, ConfigContext } from 'expo/config'
import { BRAND_DEEP_NAVY, BRAND_ACCENT_BLUE } from './src/constants/colors'

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Synapse',
  slug: 'synapse-app',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  scheme: 'synapse',
  userInterfaceStyle: 'dark',
  ios: {
    bundleIdentifier: 'com.synapse.app',
    buildNumber: '1',
    supportsTablet: false,
    infoPlist: {
      NSFaceIDUsageDescription: 'Synapse uses Face ID to unlock your vault.',
      NSMicrophoneUsageDescription:
        'Synapse uses the microphone for voice memos and Synix voice input.',
      NSCameraUsageDescription:
        'Synapse uses the camera to attach photos to captures.',
    },
  },
  android: {
    package: 'com.synapse.app',
    versionCode: 1,
    permissions: [
      'RECORD_AUDIO',
      'CAMERA',
      'USE_BIOMETRIC',
      'USE_FINGERPRINT',
    ],
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: BRAND_DEEP_NAVY,
    },
    predictiveBackGestureEnabled: false,
  },
  web: {
    favicon: './assets/favicon.png',
  },
  extra: {
    ...config.extra,
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://backend-production-44ae.up.railway.app',
  },
  plugins: [
    './plugins/withCompatibleAndroidGradle.cjs',
    'expo-status-bar',
    'expo-web-browser',
    'expo-secure-store',
    [
      'expo-local-authentication',
      {
        faceIDPermission: 'Synapse uses Face ID to unlock your vault.',
      },
    ],
    [
      'expo-notifications',
      {
        color: BRAND_ACCENT_BLUE,
      },
    ],
  ],
})
