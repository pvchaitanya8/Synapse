/** Live time belongs to this tab. Wall-clock changes never add elapsed work. */
export type FocusMode = 'work' | 'break'
export type FocusClock = {
  mode: FocusMode; durationSeconds: number; startedAt: number; startedMonotonic: number; completedAt: number | null
  elapsedMs: number; anchor: number | null; state: 'running' | 'paused' | 'complete'
}

export function focusMinutes(raw: string): number | null {
  if (!/^\d{1,3}$/.test(raw)) return null
  const value = Number(raw)
  return value >= 1 && value <= 180 ? value : null
}

export function beginFocus(mode: FocusMode, minutes: number, wall: number, monotonic: number): FocusClock {
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 180 || !Number.isFinite(wall) || !Number.isFinite(monotonic)) {
    throw new Error('Choose a duration from 1 to 180 minutes.')
  }
  return { mode, durationSeconds: minutes * 60, startedAt: wall, startedMonotonic: monotonic, completedAt: null,
    elapsedMs: 0, anchor: monotonic, state: 'running' }
}

export function advanceFocus(clock: FocusClock, monotonic: number): FocusClock {
  if (clock.state !== 'running' || clock.anchor === null || !Number.isFinite(monotonic)) return clock
  const elapsedMs = Math.min(clock.durationSeconds * 1000, clock.elapsedMs + Math.max(0, monotonic - clock.anchor))
  if (elapsedMs >= clock.durationSeconds * 1000) return { ...clock, elapsedMs, anchor: null, state: 'complete',
    completedAt: clock.startedAt + Math.max(elapsedMs, monotonic - clock.startedMonotonic) }
  return { ...clock, elapsedMs, anchor: Math.max(clock.anchor, monotonic) }
}

export function pauseFocus(clock: FocusClock, monotonic: number): FocusClock {
  const current = advanceFocus(clock, monotonic)
  return current.state === 'complete' ? current : { ...current, state: 'paused', anchor: null }
}

export function resumeFocus(clock: FocusClock, monotonic: number): FocusClock {
  return clock.state === 'paused' ? { ...clock, state: 'running', anchor: monotonic } : clock
}

export function focusRemaining(clock: FocusClock): number {
  return Math.max(0, Math.ceil(clock.durationSeconds - clock.elapsedMs / 1000))
}

export function focusDisplay(seconds: number): string {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`
}
