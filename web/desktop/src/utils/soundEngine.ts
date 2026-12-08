import { useSettingsStore } from '../store/settingsStore'

export type SoundProfile = 'digital' | 'melodic' | 'stringed' | 'signal' | 'resonance'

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

type SoundDef = { type: OscillatorType; freq: number; duration: number; gain: number }

/** Union of all events for profile lookup */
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
let audioContext: AudioContext | null = null

/**
 * Ensure the AudioContext singleton is available and resumed.
 * Returns null if Web Audio API is not available.
 */
function ensureAudioContext(): AudioContext | null {
  if (!audioContext) {
    type AudioContextWindow = Window & { webkitAudioContext?: typeof AudioContext }
    const AudioCtx = window.AudioContext || (window as AudioContextWindow).webkitAudioContext
    if (!AudioCtx) return null
    audioContext = new AudioCtx()
  }

  // Resume context if suspended (browser autoplay policy)
  if (audioContext.state === 'suspended') {
    audioContext.resume()
  }

  return audioContext
}

/**
 * Internal: plays a sound definition through the Web Audio API.
 */
function emitTone(def: SoundDef, ctx: AudioContext): void {
  const oscillator = ctx.createOscillator()
  const gainNode = ctx.createGain()

  oscillator.type = def.type
  oscillator.frequency.setValueAtTime(def.freq, ctx.currentTime)

  // Avoid clicks with a quick attack and decay
  gainNode.gain.setValueAtTime(0, ctx.currentTime)
  gainNode.gain.linearRampToValueAtTime(def.gain, ctx.currentTime + 0.02)
  gainNode.gain.linearRampToValueAtTime(0, ctx.currentTime + def.duration / 1000)

  oscillator.connect(gainNode)
  gainNode.connect(ctx.destination)

  oscillator.start()
  oscillator.stop(ctx.currentTime + def.duration / 1000)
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

  const ctx = ensureAudioContext()
  if (!ctx) return

  const def = PROFILES[settings.soundProfile][event]
  emitTone(def, ctx)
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

  const ctx = ensureAudioContext()
  if (!ctx) return

  const def = PROFILES[settings.soundProfile][event]
  emitTone(def, ctx)
}
