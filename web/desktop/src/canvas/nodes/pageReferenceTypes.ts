import type { CanvasNode } from '../../types/workspace'

export interface PageReferencePayload {
  pageId: string
}

export function parsePageReferencePayload(node: CanvasNode): PageReferencePayload | null {
  if (!node.properties) return null
  try {
    const parsed = JSON.parse(node.properties) as Partial<PageReferencePayload>
    if (typeof parsed.pageId === 'string' && parsed.pageId.length > 0) {
      return { pageId: parsed.pageId }
    }
  } catch {
    return null
  }
  return null
}
