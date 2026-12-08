import type { InkViewport } from './inkCoordinates'

type Bounds = { x: number; y: number; width: number; height: number }
type Surface = { width: number; height: number; ratio: number; viewport: InkViewport }

// Only the transient stroke owns this invalidation region; committed ink is on another layer.
export class InkPreviewInvalidation {
  private surface: Surface | null = null
  private bounds: Bounds | null = null
  private invalidated = true

  invalidate() { this.invalidated = true }

  clear(context: CanvasRenderingContext2D, viewport: InkViewport, ratio: number) {
    const { width, height } = context.canvas
    const previous = this.surface
    context.setTransform(1, 0, 0, 1, 0, 0)
    if (this.invalidated || !previous || previous.width !== width || previous.height !== height
      || previous.ratio !== ratio || previous.viewport.x !== viewport.x || previous.viewport.y !== viewport.y
      || previous.viewport.zoom !== viewport.zoom) context.clearRect(0, 0, width, height)
    else if (this.bounds) context.clearRect(this.bounds.x, this.bounds.y, this.bounds.width, this.bounds.height)
    this.surface = { width, height, ratio, viewport: { ...viewport } }
    this.bounds = null
    this.invalidated = false
  }

  remember(points: readonly (readonly number[])[], radius = 0) {
    if (!this.surface || !points.length) return
    const { width, height, ratio, viewport } = this.surface
    const scale = ratio * viewport.zoom
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [x, y] of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) { this.invalidate(); return }
      minX = Math.min(minX, x); minY = Math.min(minY, y)
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
    }
    // Two device pixels cover antialiasing outside the actual freehand outline.
    const left = Math.max(0, Math.floor((minX - radius) * scale + viewport.x * ratio) - 2)
    const top = Math.max(0, Math.floor((minY - radius) * scale + viewport.y * ratio) - 2)
    const right = Math.min(width, Math.ceil((maxX + radius) * scale + viewport.x * ratio) + 2)
    const bottom = Math.min(height, Math.ceil((maxY + radius) * scale + viewport.y * ratio) + 2)
    this.bounds = right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
  }
}
