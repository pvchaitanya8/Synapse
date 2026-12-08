export function formatTimeRange(startIso: string, endIso: string, timeZone?: string, use24Hour = false): string {
  const start = new Date(startIso)
  const end = new Date(endIso)
  const format = (value: Date) => value.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: !use24Hour,
    timeZone,
  })
  return `${format(start)} – ${format(end)}`
}
