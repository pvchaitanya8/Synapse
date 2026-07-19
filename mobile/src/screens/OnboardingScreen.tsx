import React, { useCallback, useMemo } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native'
import { useOnboardingStore } from '../store/onboardingStore'
import type { OnboardingStep } from '../store/onboardingStore'

const STEP_CONFIG: Record<OnboardingStep, { emoji: string; title: string; subtitle: string }> = {
  welcome: {
    emoji: '👋',
    title: 'Welcome to Synapse',
    subtitle: 'Your all-in-one workspace for thoughts, tasks, and knowledge.',
  },
  questionnaire: {
    emoji: '📋',
    title: 'Getting to Know You',
    subtitle: 'Help us personalize your experience.',
  },
  ai_engine: {
    emoji: '🤖',
    title: 'AI Engine',
    subtitle: 'Local AI inference is available on desktop. Configure it there for the best experience.',
  },
  secure_vault: {
    emoji: '🔐',
    title: 'Secure Your Vault',
    subtitle: 'Enable biometric authentication to protect your data.',
  },
  workspace: {
    emoji: '🏠',
    title: 'Your Workspace',
    subtitle: 'Everything is set up and ready to go. Explore pages, quests, captures, and more.',
  },
  complete: {
    emoji: '🎉',
    title: 'All Set!',
    subtitle: 'Synapse is ready. Your personalized welcome page has been created.',
  },
}

const STEP_ORDER: readonly OnboardingStep[] = [
  'welcome',
  'questionnaire',
  'ai_engine',
  'secure_vault',
  'workspace',
  'complete',
]

const USAGE_OPTIONS = [
  { value: 'personal', label: '🧑 Personal' },
  { value: 'work', label: '💼 Work' },
  { value: 'student', label: '🎓 Student' },
  { value: 'creative', label: '🎨 Creative' },
]

const ROLE_OPTIONS = [
  { value: 'developer', label: '💻 Developer' },
  { value: 'designer', label: '🎨 Designer' },
  { value: 'manager', label: '📊 Manager' },
  { value: 'researcher', label: '🔬 Researcher' },
  { value: 'other', label: '🌟 Other' },
]

const TEAM_SIZE_OPTIONS = [
  { value: 'solo', label: '👤 Solo' },
  { value: 'small', label: '👥 2-10' },
  { value: 'medium', label: '🏢 11-50' },
  { value: 'large', label: '🏛️ 50+' },
]

export default function OnboardingScreen() {
  const currentStep = useOnboardingStore((s) => s.currentStep)
  const questionnaireAnswers = useOnboardingStore((s) => s.questionnaireAnswers)
  const isSubmitting = useOnboardingStore((s) => s.isSubmitting)
  const error = useOnboardingStore((s) => s.error)
  const nextStep = useOnboardingStore((s) => s.nextStep)
  const prevStep = useOnboardingStore((s) => s.prevStep)
  const setQuestionnaireAnswer = useOnboardingStore((s) => s.setQuestionnaireAnswer)
  const completeOnboarding = useOnboardingStore((s) => s.completeOnboarding)

  const currentStepIndex = useMemo(
    () => STEP_ORDER.indexOf(currentStep),
    [currentStep]
  )
  const config = STEP_CONFIG[currentStep]
  const isFirstStep = currentStepIndex === 0
  const isLastStep = currentStep === 'complete'
  const isWorkspaceStep = currentStep === 'workspace'

  const handleNext = useCallback(async () => {
    if (isWorkspaceStep) {
      // Trigger backend completion before advancing to the final step
      try {
        await completeOnboarding()
      } catch {
        Alert.alert('Error', 'Failed to complete onboarding. Please try again.')
        return
      }
    }
    nextStep()
  }, [isWorkspaceStep, completeOnboarding, nextStep])

  const renderQuestionnaireContent = useCallback(() => {
    return (
      <View style={styles.questionnaireContainer}>
        <Text style={styles.questionLabel}>What do you use Synapse for?</Text>
        <View style={styles.optionGrid}>
          {USAGE_OPTIONS.map((opt) => (
            <TouchableOpacity
              key={opt.value}
              style={[
                styles.optionBtn,
                questionnaireAnswers.usage_type === opt.value && styles.optionBtnSelected,
              ]}
              onPress={() => setQuestionnaireAnswer('usage_type', opt.value)}
            >
              <Text
                style={[
                  styles.optionText,
                  questionnaireAnswers.usage_type === opt.value && styles.optionTextSelected,
                ]}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.questionLabel}>Your role</Text>
        <View style={styles.optionGrid}>
          {ROLE_OPTIONS.map((opt) => (
            <TouchableOpacity
              key={opt.value}
              style={[
                styles.optionBtn,
                questionnaireAnswers.role === opt.value && styles.optionBtnSelected,
              ]}
              onPress={() => setQuestionnaireAnswer('role', opt.value)}
            >
              <Text
                style={[
                  styles.optionText,
                  questionnaireAnswers.role === opt.value && styles.optionTextSelected,
                ]}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.questionLabel}>Team size</Text>
        <View style={styles.optionGrid}>
          {TEAM_SIZE_OPTIONS.map((opt) => (
            <TouchableOpacity
              key={opt.value}
              style={[
                styles.optionBtn,
                questionnaireAnswers.team_size === opt.value && styles.optionBtnSelected,
              ]}
              onPress={() => setQuestionnaireAnswer('team_size', opt.value)}
            >
              <Text
                style={[
                  styles.optionText,
                  questionnaireAnswers.team_size === opt.value && styles.optionTextSelected,
                ]}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    )
  }, [questionnaireAnswers, setQuestionnaireAnswer])

  const renderAiEngineContent = useCallback(() => {
    return (
      <View style={styles.deferredPlaceholder}>
        <Text style={styles.deferredIcon}>💻</Text>
        <Text style={styles.deferredTitle}>Configure on Desktop</Text>
        <Text style={styles.deferredSubtitle}>
          Local AI inference requires the desktop application.
          {'\n'}Open Synapse Desktop → Settings → AI Engine to configure.
        </Text>
      </View>
    )
  }, [])

  const renderSecureVaultContent = useCallback(() => {
    return (
      <View style={styles.secureVaultContainer}>
        <Text style={styles.secureVaultIcon}>🔐</Text>
        <Text style={styles.secureVaultText}>
          Biometric authentication is automatically enabled on this device.
          {'\n\n'}Your data is protected with Face ID / Fingerprint when the app is locked.
        </Text>
      </View>
    )
  }, [])

  const renderStepContent = () => {
    switch (currentStep) {
      case 'questionnaire':
        return renderQuestionnaireContent()
      case 'ai_engine':
        return renderAiEngineContent()
      case 'secure_vault':
        return renderSecureVaultContent()
      default:
        return null
    }
  }

  return (
    <View style={styles.container}>
      {/* Progress indicator */}
      <View style={styles.progressBar}>
        {STEP_ORDER.map((step, idx) => (
          <View
            key={step}
            style={[
              styles.progressDot,
              idx <= currentStepIndex && styles.progressDotActive,
              idx === currentStepIndex && styles.progressDotCurrent,
            ]}
          />
        ))}
      </View>

      <ScrollView
        style={styles.scrollContent}
        contentContainerStyle={styles.scrollContentContainer}
        showsVerticalScrollIndicator={false}
      >
        {/* Step header */}
        <View style={styles.stepHeader}>
          <Text style={styles.stepEmoji}>{config.emoji}</Text>
          <Text style={styles.stepTitle}>{config.title}</Text>
          <Text style={styles.stepSubtitle}>{config.subtitle}</Text>
        </View>

        {/* Step-specific content */}
        {renderStepContent()}

        {/* Error display */}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
      </ScrollView>

      {/* Navigation buttons */}
      <View style={styles.navBar}>
        {!isFirstStep && !isLastStep ? (
          <TouchableOpacity style={styles.backBtn} onPress={prevStep}>
            <Text style={styles.backBtnText}>← Back</Text>
          </TouchableOpacity>
        ) : (
          <View />
        )}

        {!isLastStep && (
          <TouchableOpacity
            style={[styles.nextBtn, isSubmitting && styles.nextBtnDisabled]}
            onPress={() => void handleNext()}
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.nextBtnText}>
                {isWorkspaceStep ? 'Complete Setup →' : 'Next →'}
              </Text>
            )}
          </TouchableOpacity>
        )}

        {isLastStep && (
          <TouchableOpacity
            style={styles.nextBtn}
            onPress={() => { void completeOnboarding() }}
          >
            <Text style={styles.nextBtnText}>Get Started →</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  progressBar: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    paddingTop: 60,
    paddingBottom: 16,
  },
  progressDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#2a2d36',
  },
  progressDotActive: {
    backgroundColor: '#6f7cf7',
  },
  progressDotCurrent: {
    width: 24,
    borderRadius: 4,
  },
  scrollContent: { flex: 1 },
  scrollContentContainer: {
    padding: 24,
    paddingBottom: 40,
    alignItems: 'center',
  },
  stepHeader: {
    alignItems: 'center',
    marginBottom: 32,
  },
  stepEmoji: { fontSize: 64, marginBottom: 16 },
  stepTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#e8eaed',
    textAlign: 'center',
    marginBottom: 8,
  },
  stepSubtitle: {
    fontSize: 16,
    color: '#8b8f96',
    textAlign: 'center',
    lineHeight: 24,
    maxWidth: 320,
  },
  questionnaireContainer: { width: '100%', gap: 16 },
  questionLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: '#e8eaed',
    marginBottom: 4,
  },
  optionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  optionBtn: {
    backgroundColor: '#1a1c23',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#2a2d36',
  },
  optionBtnSelected: {
    borderColor: '#6f7cf7',
    backgroundColor: '#1e2250',
  },
  optionText: {
    color: '#8b8f96',
    fontSize: 14,
    fontWeight: '500',
  },
  optionTextSelected: {
    color: '#e8eaed',
  },
  deferredPlaceholder: {
    alignItems: 'center',
    backgroundColor: '#1a1c23',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2a2d36',
    borderStyle: 'dashed',
    padding: 32,
    marginTop: 8,
    width: '100%',
  },
  deferredIcon: { fontSize: 32, marginBottom: 12 },
  deferredTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#e8eaed',
    marginBottom: 8,
  },
  deferredSubtitle: {
    fontSize: 14,
    color: '#8b8f96',
    textAlign: 'center',
    lineHeight: 22,
  },
  secureVaultContainer: {
    alignItems: 'center',
    backgroundColor: '#1a1c23',
    borderRadius: 12,
    padding: 32,
    width: '100%',
  },
  secureVaultIcon: { fontSize: 48, marginBottom: 16 },
  secureVaultText: {
    fontSize: 15,
    color: '#8b8f96',
    textAlign: 'center',
    lineHeight: 24,
  },
  errorText: {
    color: '#ff4444',
    fontSize: 13,
    marginTop: 12,
    textAlign: 'center',
  },
  navBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    paddingBottom: 32,
    borderTopWidth: 1,
    borderTopColor: '#1e2028',
  },
  backBtn: {
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  backBtnText: {
    color: '#8b8f96',
    fontSize: 16,
    fontWeight: '500',
  },
  nextBtn: {
    backgroundColor: '#6f7cf7',
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 24,
    minWidth: 120,
    alignItems: 'center',
  },
  nextBtnDisabled: { opacity: 0.6 },
  nextBtnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
})
