import type { CanvasNode } from '../../types/workspace'

export interface ImageNodePayload {
  src: string
  fileName: string
  alt: string
}

export function parseImageNodePayload(node: CanvasNode): ImageNodePayload | null {
  if (!node.properties) return null
  try {
    const parsed = JSON.parse(node.properties) as Partial<ImageNodePayload>
    if (typeof parsed.src === 'string' && parsed.src.length > 0) {
      return {
        src: parsed.src,
        fileName: typeof parsed.fileName === 'string' ? parsed.fileName : 'image',
        alt: typeof parsed.alt === 'string' ? parsed.alt : 'Canvas image',
      }
    }
  } catch {
    return null
  }
  return null
}
