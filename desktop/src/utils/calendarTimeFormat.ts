export function formatTimeRange(startIso: string, endIso: string): string {
  const start = new Date(startIso)
  const end = new Date(endIso)
  const format = (value: Date) => value.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `${format(start)} – ${format(end)}`
}
