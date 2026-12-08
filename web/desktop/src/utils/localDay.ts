export function localDateInput(value: Date = new Date()): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

/** Recheck civil time after sleep/clock changes; never assume a day is 24 hours. */
export function observeLocalDay(onChange: (day: string) => void): () => void {
  let previous: string | undefined
  let previousTimeZone: string | undefined
  let timer: ReturnType<typeof setTimeout>
  let disposed = false
  const check = () => {
    if (disposed) return
    clearTimeout(timer)
    const now = new Date()
    const day = localDateInput(now)
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (day !== previous || timeZone !== previousTimeZone) {
      previous = day
      previousTimeZone = timeZone
      onChange(day)
    }
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    timer = setTimeout(check, Math.max(1, Math.min(60_000, midnight.getTime() - now.getTime())))
  }
  window.addEventListener('focus', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', check)
  check()
  return () => {
    disposed = true
    clearTimeout(timer)
    window.removeEventListener('focus', check)
    window.removeEventListener('pageshow', check)
    document.removeEventListener('visibilitychange', check)
  }
}
