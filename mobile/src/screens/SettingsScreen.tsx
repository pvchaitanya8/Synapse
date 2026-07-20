import React, { useCallback, useEffect } from 'react'
import { Alert, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { SettingsStackParams } from '../navigation/AppNavigator'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore, type MobileLandingView, type MobileThemeAccent, type SoundProfile } from '../store/settingsStore'
import { mmkvCache } from '../cache/mmkvCache'
import {
  ACCENT_PRIMARY,
  BG_VOID,
  BORDER_PANEL,
  BORDER_SUBTLE,
  DANGER,
  getMobileThemeAccentColor,
  SURFACE_1,
  SURFACE_ACTIVE,
  SURFACE_LOW,
  TEXT_MUTED,
  TEXT_PRIMARY,
  WHITE,
} from '../constants/colors'

const AUTO_LOCK_OPTIONS = [
  { value: 1, label: '1m' },
  { value: 5, label: '5m' },
  { value: 15, label: '15m' },
  { value: 30, label: '30m' },
  { value: 0, label: 'Never' },
]

const THEME_OPTIONS: { value: MobileThemeAccent; label: string }[] = [
  { value: 'blue', label: 'Blue' },
  { value: 'purple', label: 'Purple' },
  { value: 'pink', label: 'Pink' },
  { value: 'teal', label: 'Teal' },
]

const LANDING_OPTIONS: { value: MobileLandingView; label: string }[] = [
  { value: 'home', label: 'Home' },
  { value: 'last-used', label: 'Last-used' },
]

const SOUND_PROFILE_OPTIONS: { value: SoundProfile; label: string }[] = [
  { value: 'digital', label: 'Digital' },
  { value: 'melodic', label: 'Melodic' },
  { value: 'stringed', label: 'Stringed' },
  { value: 'signal', label: 'Signal' },
  { value: 'resonance', label: 'Resonance' },
]

type SettingsScreenProps = NativeStackScreenProps<SettingsStackParams, 'SettingsMain'>

function SettingCard({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children: React.ReactNode
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardCopy}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardSubtitle}>{subtitle}</Text>
      </View>
      {children}
    </View>
  )
}

function OptionRow<T extends string>({
  value,
  options,
  onChange,
  accentColor = ACCENT_PRIMARY,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  accentColor?: string
}) {
  return (
    <View style={styles.optionRow}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <TouchableOpacity
            key={option.value}
            style={[
              styles.optionButton,
              selected && styles.optionButtonSelected,
              selected && { backgroundColor: accentColor, borderColor: accentColor },
            ]}
            onPress={() => onChange(option.value)}
          >
            <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{option.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

export default function SettingsScreen({ navigation }: SettingsScreenProps) {
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const isMinimalMode = useSettingsStore((s) => s.isMinimalMode)
  const setMinimalMode = useSettingsStore((s) => s.setMinimalMode)
  const autoLockTimeout = useSettingsStore((s) => s.autoLockTimeout)
  const setAutoLockTimeout = useSettingsStore((s) => s.setAutoLockTimeout)
  const locale = useSettingsStore((s) => s.locale)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const defaultLandingView = useSettingsStore((s) => s.defaultLandingView)
  const setDefaultLandingView = useSettingsStore((s) => s.setDefaultLandingView)
  const themeAccent = useSettingsStore((s) => s.themeAccent)
  const setThemeAccent = useSettingsStore((s) => s.setThemeAccent)
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)
  const setReduceMotion = useSettingsStore((s) => s.setReduceMotion)
  const soundProfile = useSettingsStore((s) => s.soundProfile)
  const setSoundProfile = useSettingsStore((s) => s.setSoundProfile)
  const soundEnabled = useSettingsStore((s) => s.soundEnabled)
  const setSoundEnabled = useSettingsStore((s) => s.setSoundEnabled)
  const uiSoundsEnabled = useSettingsStore((s) => s.uiSoundsEnabled)
  const setUiSoundsEnabled = useSettingsStore((s) => s.setUiSoundsEnabled)
  const dndEnabled = useSettingsStore((s) => s.dndEnabled)
  const setDndEnabled = useSettingsStore((s) => s.setDndEnabled)
  const isSyncing = useSettingsStore((s) => s.isSyncing)
  const error = useSettingsStore((s) => s.error)
  const loadSettingsFromBackend = useSettingsStore((s) => s.loadSettingsFromBackend)
  const accentColor = getMobileThemeAccentColor(themeAccent)

  useEffect(() => {
    void loadSettingsFromBackend()
  }, [loadSettingsFromBackend])

  const handleLogout = useCallback(() => {
    Alert.alert('Logout', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Logout', style: 'destructive', onPress: async () => { mmkvCache.clearAll(); await logout() } },
    ])
  }, [logout])

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.contentContainer}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Settings</Text>
        <Text style={styles.headerSubtitle}>{user?.email ?? 'Synapse mobile'}</Text>
      </View>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.label}>General</Text>
        <SettingCard
          title="App mode"
          subtitle={isSyncing ? 'Saving mode preference...' : 'Minimal mode keeps AI-heavy surfaces out of the way.'}
        >
          <Switch
            value={isMinimalMode}
            onValueChange={setMinimalMode}
            trackColor={{ false: BORDER_PANEL, true: accentColor }}
            thumbColor={isMinimalMode ? WHITE : TEXT_MUTED}
          />
        </SettingCard>

        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Auto-lock timeout</Text>
          <Text style={styles.groupSubtitle}>Mobile V1 stores this preference for parity. OS-level app locking is handled by the platform.</Text>
          <OptionRow
            value={String(autoLockTimeout)}
            options={AUTO_LOCK_OPTIONS.map((option) => ({ value: String(option.value), label: option.label }))}
            onChange={(value) => setAutoLockTimeout(Number(value))}
            accentColor={accentColor}
          />
        </View>

        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Language</Text>
          <Text style={styles.groupSubtitle}>V1 supports English only.</Text>
          <OptionRow
            value={locale}
            options={[{ value: 'en', label: 'English' }]}
            onChange={(value) => setLocale(value)}
            accentColor={accentColor}
          />
        </View>

        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Default landing view</Text>
          <OptionRow
            value={defaultLandingView}
            options={LANDING_OPTIONS}
            onChange={setDefaultLandingView}
            accentColor={accentColor}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Appearance</Text>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Theme accent</Text>
          <Text style={styles.groupSubtitle}>Mobile V1 stores the same four accent choices as desktop.</Text>
          <OptionRow
            value={themeAccent}
            options={THEME_OPTIONS}
            onChange={setThemeAccent}
            accentColor={accentColor}
          />
        </View>

        <SettingCard
          title="Reduce motion"
          subtitle="Stores the app-level reduced-motion preference for mobile flows."
        >
          <Switch
            value={reduceMotion}
            onValueChange={setReduceMotion}
            trackColor={{ false: BORDER_PANEL, true: accentColor }}
            thumbColor={reduceMotion ? WHITE : TEXT_MUTED}
          />
        </SettingCard>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Notifications</Text>
        <SettingCard
          title="Notification sounds"
          subtitle="Allow reminder and notification alert sounds."
        >
          <Switch
            value={soundEnabled}
            onValueChange={setSoundEnabled}
            trackColor={{ false: BORDER_PANEL, true: accentColor }}
            thumbColor={soundEnabled ? WHITE : TEXT_MUTED}
          />
        </SettingCard>
        <SettingCard
          title="Dynamic UI sounds"
          subtitle="Allow lightweight interface sound feedback."
        >
          <Switch
            value={uiSoundsEnabled}
            onValueChange={setUiSoundsEnabled}
            trackColor={{ false: BORDER_PANEL, true: accentColor }}
            thumbColor={uiSoundsEnabled ? WHITE : TEXT_MUTED}
          />
        </SettingCard>
        <SettingCard
          title="Do not disturb"
          subtitle="Silence non-critical notification sounds."
        >
          <Switch
            value={dndEnabled}
            onValueChange={setDndEnabled}
            trackColor={{ false: BORDER_PANEL, true: accentColor }}
            thumbColor={dndEnabled ? WHITE : TEXT_MUTED}
          />
        </SettingCard>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Sound profile</Text>
          <OptionRow
            value={soundProfile}
            options={SOUND_PROFILE_OPTIONS}
            onChange={setSoundProfile}
            accentColor={accentColor}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>AI & Privacy</Text>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Synix mobile</Text>
          <Text style={styles.groupSubtitle}>V1 mobile keeps Synix lightweight and chat-only. Voice and autonomous writes remain desktop-only.</Text>
          <TouchableOpacity
            style={[styles.secondaryButton, { borderColor: accentColor }]}
            onPress={() => navigation.navigate('SynixChat')}
          >
            <Text style={[styles.secondaryButtonText, { color: accentColor }]}>Open Synix Chat</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Content boundaries</Text>
          <Text style={styles.groupSubtitle}>Local vaults remain air-gapped. Per-entity exclude-from-AI controls live on the entities themselves.</Text>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Sync & Storage</Text>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Sync status</Text>
          <Text style={styles.groupSubtitle}>Mobile V1 uses backend-backed companion data and does not expose the desktop outbox diagnostics.</Text>
        </View>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Storage diagnostics</Text>
          <Text style={styles.groupSubtitle}>Full local SQLite and cache diagnostics are desktop-only in V1.</Text>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Accessibility & Shortcuts</Text>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Reduce motion</Text>
          <Text style={styles.groupSubtitle}>{reduceMotion ? 'Enabled' : 'Disabled'}</Text>
        </View>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Keyboard shortcuts</Text>
          <Text style={styles.groupSubtitle}>Desktop provides the full keyboard shortcut reference. Mobile V1 uses native touch navigation.</Text>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>About</Text>
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>Synapse Mobile</Text>
          <Text style={styles.groupSubtitle}>Version 1.0.0 - Phase S14 Settings coverage</Text>
        </View>
      </View>

      <View style={styles.section}>
        <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
          <Text style={styles.logoutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.version}>Synapse Mobile v1.0.0</Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG_VOID },
  contentContainer: { paddingBottom: 40 },
  header: { padding: 16, paddingTop: 56, borderBottomWidth: 1, borderBottomColor: BORDER_SUBTLE },
  headerTitle: { fontSize: 20, fontWeight: '700', color: TEXT_PRIMARY },
  headerSubtitle: { color: TEXT_MUTED, fontSize: 13, marginTop: 4 },
  section: { paddingHorizontal: 16, marginTop: 20 },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: TEXT_MUTED,
    textTransform: 'uppercase',
    marginBottom: 8,
    letterSpacing: 0.5,
  },
  card: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: SURFACE_1,
    borderRadius: 8,
    padding: 14,
    marginBottom: 8,
  },
  cardCopy: { flex: 1, marginRight: 12 },
  cardTitle: { color: TEXT_PRIMARY, fontSize: 15, fontWeight: '600' },
  cardSubtitle: { color: TEXT_MUTED, fontSize: 12, marginTop: 2, lineHeight: 18 },
  groupCard: {
    backgroundColor: SURFACE_1,
    borderRadius: 8,
    padding: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: BORDER_PANEL,
  },
  groupTitle: { color: TEXT_PRIMARY, fontSize: 15, fontWeight: '600' },
  groupSubtitle: { color: TEXT_MUTED, fontSize: 12, marginTop: 4, lineHeight: 18 },
  secondaryButton: {
    marginTop: 12,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryButtonText: { fontSize: 13, fontWeight: '700' },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  optionButton: {
    backgroundColor: BG_VOID,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BORDER_PANEL,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  optionButtonSelected: {
    backgroundColor: SURFACE_ACTIVE,
    borderColor: ACCENT_PRIMARY,
  },
  optionText: { color: TEXT_MUTED, fontSize: 12, fontWeight: '600' },
  optionTextSelected: { color: TEXT_PRIMARY },
  errorBanner: {
    marginHorizontal: 16,
    marginTop: 16,
    borderWidth: 1,
    borderColor: DANGER,
    borderRadius: 8,
    padding: 12,
    backgroundColor: SURFACE_LOW,
  },
  errorText: { color: TEXT_PRIMARY, fontSize: 12 },
  logoutBtn: {
    borderColor: DANGER,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
  },
  logoutText: { color: DANGER, fontSize: 16, fontWeight: '600' },
  version: { color: TEXT_MUTED, fontSize: 12, textAlign: 'center', marginTop: 40 },
})
