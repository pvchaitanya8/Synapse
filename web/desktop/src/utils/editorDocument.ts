function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function createParagraphDoc(text: string): Record<string, unknown> {
  return { type: 'doc', content: [text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' }] }
}

// Repair only meaningless empty text leaves; attrs and unfamiliar payloads stay intact.
function displayNode(node: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(node.content)) return { ...node }
  return { ...node, content: node.content
    .filter(child => !(object(child) && child.type === 'text' && child.text === ''))
    .map(child => object(child) ? displayNode(child) : child) }
}

export function parseBlockContent(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content)
    return object(parsed) && parsed.type === 'doc' ? displayNode(parsed) : createParagraphDoc(content)
  } catch { return createParagraphDoc(content) }
}

export function hasBlockContentChange(serialized: string, current: string, initial: string, displayed: string | null): boolean {
  return serialized !== current && !(current === initial && serialized === displayed)
}
