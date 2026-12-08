const EXCLUDED = '[data-canvas-export-exclude="true"], .react-flow__controls, .react-flow__minimap, .react-flow__attribution, script, style, link'

function validateDimensions(width: number, height: number) {
  if (width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > 20_000_000) {
    throw new Error('This image is too large to export safely. Zoom out or use a smaller visible area.')
  }
}

function rasterImage(source: CanvasImageSource, width: number, height: number): string {
  validateDimensions(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas export context is unavailable.')
  context.drawImage(source, 0, 0)
  try {
    return canvas.toDataURL('image/png')
  } catch {
    throw new Error('An image cannot be exported securely. Upload it to this workspace and try again.')
  }
}

// A detached SVG cannot inherit the document theme or fetch authenticated images.
function snapshotNode(source: Element): Element {
  let clone = source.cloneNode(false) as Element
  if (source instanceof HTMLCanvasElement) {
    const image = document.createElement('img')
    image.src = rasterImage(source, source.width, source.height)
    clone = image
  } else if (source instanceof HTMLImageElement) {
    if (!source.complete || !source.naturalWidth) throw new Error('An image is still loading or unavailable. Retry after it loads.')
    const image = clone as HTMLImageElement
    image.removeAttribute('srcset')
    image.removeAttribute('sizes')
    image.src = rasterImage(source, source.naturalWidth, source.naturalHeight)
  }
  if (clone instanceof HTMLElement || clone instanceof SVGElement) {
    const computed = getComputedStyle(source)
    for (const property of Array.from(computed)) {
      if (!property.startsWith('--')) clone.style.setProperty(property, computed.getPropertyValue(property))
    }
    clone.style.animation = 'none'
    clone.style.transition = 'none'
  }
  if (source instanceof HTMLInputElement && clone instanceof HTMLInputElement) {
    clone.setAttribute('value', source.value)
    if (source.checked) clone.setAttribute('checked', '')
    else clone.removeAttribute('checked')
  }
  if (source instanceof HTMLTextAreaElement) {
    clone.textContent = source.value
  } else if (!(source instanceof HTMLCanvasElement)) {
    for (const child of Array.from(source.childNodes)) {
      if (child instanceof Element) {
        if (!child.matches(EXCLUDED)) clone.appendChild(snapshotNode(child))
      } else if (child.nodeType === Node.TEXT_NODE) clone.appendChild(child.cloneNode(true))
    }
  }
  return clone
}

function sanitizeFilePart(value: string): string {
  return value.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'canvas'
}

export async function exportElementToPng(element: HTMLElement, title: string): Promise<string> {
  const bounds = element.getBoundingClientRect()
  const width = Math.max(1, Math.ceil(bounds.width))
  const height = Math.max(1, Math.ceil(bounds.height))
  validateDimensions(width, height)
  const clone = snapshotNode(element) as HTMLElement
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.margin = '0'
  clone.style.position = 'relative'
  clone.style.left = '0'
  clone.style.top = '0'
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  const body = document.createElementNS(svg.namespaceURI, 'foreignObject')
  body.setAttribute('width', '100%')
  body.setAttribute('height', '100%')
  body.appendChild(clone)
  svg.appendChild(body)
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`

  const image = new Image()
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Canvas export timed out. Try a smaller visible area.')), 15_000)
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) {
          reject(new Error('Canvas export context is unavailable.'))
          return
        }
        context.drawImage(image, 0, 0)
        resolve(canvas.toDataURL('image/png'))
      } catch (error) {
        reject(error)
      } finally {
        window.clearTimeout(timeout)
      }
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      reject(new Error('Canvas export image could not be rendered.'))
    }
    image.src = svgUrl
  })

  const fileName = `${sanitizeFilePart(title)}-${new Date().toISOString().slice(0, 10)}.png`
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = fileName
  link.click()
  return fileName
}
