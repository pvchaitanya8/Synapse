export type PageVersionDiffRow = { type: 'added' | 'removed' | 'unchanged'; text: string }

function plainText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(plainText).filter(Boolean).join(' ')
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  return [typeof record.text === 'string' ? record.text : '', plainText(record.content)].filter(Boolean).join(' ')
}

export function snapshotLines(snapshot: string): string[] {
  if (snapshot === '') return []
  try {
    const parsed: unknown = JSON.parse(snapshot)
    if (Array.isArray(parsed)) {
      return parsed.map((entry, index) => {
        if (!entry || typeof entry !== 'object') return String(entry)
        const block = entry as Record<string, unknown>
        let content: unknown = block.content
        if (typeof content === 'string') {
          try { content = JSON.parse(content) } catch { /* retain plain content */ }
        }
        const label = typeof block.block_type === 'string' ? block.block_type.replaceAll('_', ' ') : `block ${index + 1}`
        return `${label}: ${plainText(content) || '(empty)'}`
      })
    }
    return JSON.stringify(parsed, null, 2).split('\n')
  } catch {
    return snapshot.split('\n')
  }
}

export function buildLineDiff(previous: string, current: string): PageVersionDiffRow[] {
  const previousLines = snapshotLines(previous)
  const currentLines = snapshotLines(current)
  const table: number[][] = Array.from({ length: previousLines.length + 1 }, () =>
    Array.from({ length: currentLines.length + 1 }, () => 0),
  )
  for (let i = previousLines.length - 1; i >= 0; i -= 1) {
    for (let j = currentLines.length - 1; j >= 0; j -= 1) {
      table[i][j] = previousLines[i] === currentLines[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const rows: PageVersionDiffRow[] = []
  let i = 0
  let j = 0
  while (i < previousLines.length && j < currentLines.length) {
    if (previousLines[i] === currentLines[j]) {
      rows.push({ type: 'unchanged', text: currentLines[j] }); i += 1; j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ type: 'removed', text: previousLines[i] }); i += 1
    } else {
      rows.push({ type: 'added', text: currentLines[j] }); j += 1
    }
  }
  while (i < previousLines.length) rows.push({ type: 'removed', text: previousLines[i++] })
  while (j < currentLines.length) rows.push({ type: 'added', text: currentLines[j++] })
  return rows
}
