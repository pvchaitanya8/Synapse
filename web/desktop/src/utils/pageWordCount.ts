type TextBlock = { block_type?: string; content: string; is_deleted?: boolean }

const textTypes = new Set(['text', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list',
  'numbered_list', 'quote', 'code', 'table'])
const inlineTypes = new Set(['doc', 'text', 'hardBreak', 'paragraph', 'heading', 'blockquote',
  'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'codeBlock',
  'table', 'tableRow', 'tableCell', 'tableHeader'])

function documentText(value: unknown, depth = 0): string {
  if (depth > 100 || !value || typeof value !== 'object' || Array.isArray(value)) return ''
  const node = value as Record<string, unknown>
  if (typeof node.type !== 'string' || !inlineTypes.has(node.type)) return ''
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : ''
  if (node.type === 'hardBreak') return '\n'
  const children = Array.isArray(node.content) ? node.content.map(child => documentText(child, depth + 1)).join('') : ''
  return `${children}\n`
}

function blockText(block: TextBlock): string {
  if (block.is_deleted || (block.block_type !== undefined && !textTypes.has(block.block_type))) return ''
  try {
    const parsed: unknown = JSON.parse(block.content)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && (parsed as Record<string, unknown>).type === 'doc') return documentText(parsed)
  } catch { /* Legacy text is displayed verbatim by the editor. */ }
  return block.content
}

// Count visible text only. IDs, properties, links, ink and diagram payloads are not prose.
export function countPageWords(blocks: readonly TextBlock[]): number {
  return blocks.reduce((total, block) => total + blockText(block).split(/[\p{White_Space}\uFEFF]+/u).filter(Boolean).length, 0)
}

export function snapshotWordCount(snapshot: string): number | null {
  try {
    const parsed: unknown = JSON.parse(snapshot)
    if (!Array.isArray(parsed) || parsed.some(row => !row || typeof row !== 'object'
      || typeof row.content !== 'string' || (row.block_type !== undefined && typeof row.block_type !== 'string')
      || (row.is_deleted !== undefined && typeof row.is_deleted !== 'boolean'))) return null
    return countPageWords(parsed as TextBlock[])
  } catch { return null }
}
