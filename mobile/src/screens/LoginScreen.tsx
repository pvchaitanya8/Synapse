import React, { useState } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet, Alert } from 'react-native'
import { useAuthStore } from '../store/authStore'

export default function LoginScreen() {
  const startGoogleOAuth = useAuthStore((s) => s.startGoogleOAuth)
  const [isLoading, setIsLoading] = useState(false)

  const handleLogin = async () => {
    setIsLoading(true)
    try {
      await startGoogleOAuth()
    } catch (error) {
      Alert.alert('Login Failed', String(error))
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>◈ Synapse</Text>
      <Text style={styles.subtitle}>Your spatial workspace</Text>

      <TouchableOpacity
        style={styles.button}
        onPress={() => void handleLogin()}
        disabled={isLoading}
      >
        {isLoading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.buttonText}>Sign in with Google</Text>
        )}
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0d0f12',
    padding: 24,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: '#e8eaed',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    color: '#8b8f96',
    marginBottom: 48,
  },
  button: {
    backgroundColor: '#4285f4',
    paddingVertical: 14,
    paddingHorizontal: 32,
    borderRadius: 8,
    minWidth: 220,
    alignItems: 'center',
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
})
