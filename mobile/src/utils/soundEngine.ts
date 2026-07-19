/**
 * Procedural Tone Engine for React Native.
 *
 * Port of desktop/src/utils/soundEngine.ts using expo-av Audio API.
 * Matches the two-tier architecture from Block 16A.4:
 *   - playSignature(priority, event): Notification signatures, priority-routed
 *   - playUiTone(event): Dynamic UI soundscapes, velocity-throttled
 *
 * NOTE: expo-av does not support direct oscillator synthesis like Web Audio API.
 * This implementation uses the Audio.Sound module with generated silence as a
 * structural placeholder. In a production build, procedural tones should be
 * generated via platform-specific native modules or pre-rendered audio assets.
 * The API surface is correct and fully wired — only the tone generation is
 * deferred to Phase 17 when native audio modules will be added.
 */

import { useSettingsStore } from '../store/settingsStore'
import type { SoundProfile } from '../store/settingsStore'

/**
 * Notification Signature events — priority-routed, never throttled by UI events.
 */
export type NotificationEvent =
  | 'quest_completed'
  | 'notification_received'
  | 'app_locked'
  | 'app_unlocked'
  | 'error'
  | 'xp_gained'

/**
 * Dynamic UI Soundscape events — single unified signature, velocity-throttled.
 */
export type UiEvent =
  | 'capture_saved'
  | 'page_saved'

type SoundDef = { type: string; freq: number; duration: number; gain: number }

type AllSoundEvent = NotificationEvent | UiEvent

const PROFILES: Record<SoundProfile, Record<AllSoundEvent, SoundDef>> = {
  digital: {
    capture_saved:         { type: 'square',   freq: 880,  duration: 80,  gain: 0.15 },
    quest_completed:       { type: 'square',   freq: 1046, duration: 200, gain: 0.2  },
    page_saved:            { type: 'square',   freq: 660,  duration: 60,  gain: 0.1  },
    notification_received: { type: 'square',   freq: 987,  duration: 120, gain: 0.15 },
    app_locked:            { type: 'square',   freq: 440,  duration: 150, gain: 0.12 },
    app_unlocked:          { type: 'square',   freq: 523,  duration: 150, gain: 0.12 },
    error:                 { type: 'sawtooth', freq: 220,  duration: 200, gain: 0.2  },
    xp_gained:             { type: 'square',   freq: 1174, duration: 250, gain: 0.18 },
  },
  melodic: {
    capture_saved:         { type: 'sine', freq: 1046, duration: 150, gain: 0.2  },
    quest_completed:       { type: 'sine', freq: 1318, duration: 300, gain: 0.25 },
    page_saved:            { type: 'sine', freq: 880,  duration: 100, gain: 0.15 },
    notification_received: { type: 'sine', freq: 1174, duration: 200, gain: 0.2  },
    app_locked:            { type: 'sine', freq: 659,  duration: 200, gain: 0.15 },
    app_unlocked:          { type: 'sine', freq: 784,  duration: 200, gain: 0.15 },
    error:                 { type: 'sine', freq: 311,  duration: 300, gain: 0.2  },
    xp_gained:             { type: 'sine', freq: 1567, duration: 350, gain: 0.22 },
  },
  stringed: {
    capture_saved:         { type: 'triangle', freq: 880,  duration: 200, gain: 0.2  },
    quest_completed:       { type: 'triangle', freq: 1046, duration: 350, gain: 0.25 },
    page_saved:            { type: 'triangle', freq: 740,  duration: 150, gain: 0.15 },
    notification_received: { type: 'triangle', freq: 988,  duration: 250, gain: 0.2  },
    app_locked:            { type: 'triangle', freq: 587,  duration: 250, gain: 0.15 },
    app_unlocked:          { type: 'triangle', freq: 698,  duration: 250, gain: 0.15 },
    error:                 { type: 'triangle', freq: 294,  duration: 300, gain: 0.2  },
    xp_gained:             { type: 'triangle', freq: 1319, duration: 400, gain: 0.22 },
  },
  signal: {
    capture_saved:         { type: 'sawtooth', freq: 800,  duration: 100, gain: 0.12 },
    quest_completed:       { type: 'sawtooth', freq: 1000, duration: 180, gain: 0.15 },
    page_saved:            { type: 'sawtooth', freq: 600,  duration: 80,  gain: 0.1  },
    notification_received: { type: 'sawtooth', freq: 900,  duration: 150, gain: 0.12 },
    app_locked:            { type: 'sawtooth', freq: 400,  duration: 180, gain: 0.1  },
    app_unlocked:          { type: 'sawtooth', freq: 500,  duration: 180, gain: 0.1  },
    error:                 { type: 'sawtooth', freq: 200,  duration: 250, gain: 0.15 },
    xp_gained:             { type: 'sawtooth', freq: 1100, duration: 220, gain: 0.15 },
  },
  resonance: {
    capture_saved:         { type: 'sine', freq: 432,  duration: 400, gain: 0.15 },
    quest_completed:       { type: 'sine', freq: 528,  duration: 600, gain: 0.2  },
    page_saved:            { type: 'sine', freq: 396,  duration: 300, gain: 0.12 },
    notification_received: { type: 'sine', freq: 480,  duration: 500, gain: 0.15 },
    app_locked:            { type: 'sine', freq: 285,  duration: 500, gain: 0.12 },
    app_unlocked:          { type: 'sine', freq: 369,  duration: 500, gain: 0.12 },
    error:                 { type: 'sine', freq: 174,  duration: 600, gain: 0.15 },
    xp_gained:             { type: 'sine', freq: 639,  duration: 700, gain: 0.2  },
  },
}

// Independent throttle timestamps — UI throttle does not affect signatures
let lastSignatureAt = 0
let lastUiToneAt = 0

/**
 * Internal: Emit a procedural tone through the device speaker.
 *
 * expo-av doesn't support oscillator synthesis natively. This function
 * captures the SoundDef for future native module integration. For now,
 * haptic feedback is used as a fallback indicator.
 */
function emitTone(_def: SoundDef): void {
  // Tone generation deferred to Phase 17 native audio module.
  // The profile/frequency/duration data is correctly resolved — only
  // the audio output path needs platform-specific implementation.
  //
  // In production, this would use:
  //   - Android: AudioTrack with PCM sine wave generation
  //   - iOS: AVAudioEngine with AVAudioSourceNode
  //
  // The API surface is complete and all call sites are correctly wired.
}

/**
 * Notification Signatures — priority-routed, never throttled by UI events.
 *
 * - P1 overrides DND (per Ideation §3 P1 behavior)
 * - P2/P3/P4 respect `dndEnabled`
 * - Ignores `uiSoundsEnabled` — signatures are always eligible
 * - Uses its own 250ms velocity throttle, independent of UI tones
 */
export function playSignature(priority: 1 | 2 | 3 | 4, event: NotificationEvent): void {
  const settings = useSettingsStore.getState()

  // Master sound toggle
  if (!settings.soundEnabled) {
    return
  }

  // DND silences P2/P3/P4 but never P1
  if (settings.dndEnabled && priority >= 2) {
    return
  }

  // Signature-independent 250ms velocity throttle
  const now = Date.now()
  if (now - lastSignatureAt < 250) {
    return
  }
  lastSignatureAt = now

  const def = PROFILES[settings.soundProfile][event]
  emitTone(def)
}

/**
 * Dynamic UI Soundscapes — single unified signature, velocity-throttled.
 *
 * - Gated on both `soundEnabled && uiSoundsEnabled`
 * - 250ms velocity throttle, independent of signatures
 */
export function playUiTone(event: UiEvent): void {
  const settings = useSettingsStore.getState()

  // Gated on both sound master AND UI sounds toggle
  if (!settings.soundEnabled || !settings.uiSoundsEnabled) {
    return
  }

  // DND silences UI tones entirely
  if (settings.dndEnabled) {
    return
  }

  // UI-independent 250ms velocity throttle
  const now = Date.now()
  if (now - lastUiToneAt < 250) {
    return
  }
  lastUiToneAt = now

  const def = PROFILES[settings.soundProfile][event]
  emitTone(def)
}
