function collectDocumentCss(): string {
  const chunks: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules).map((rule) => rule.cssText)
      chunks.push(rules.join('\n'))
    } catch {
      // Cross-origin stylesheets cannot be serialized; local app styles still cover the export.
    }
  }
  return chunks.join('\n')
}

function sanitizeFilePart(value: string): string {
  return value.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'canvas'
}

export async function exportElementToPng(element: HTMLElement, title: string): Promise<string> {
  const bounds = element.getBoundingClientRect()
  const width = Math.max(1, Math.ceil(bounds.width))
  const height = Math.max(1, Math.ceil(bounds.height))
  const clone = element.cloneNode(true) as HTMLElement

  clone.querySelectorAll('[data-canvas-export-exclude="true"], .react-flow__controls, .react-flow__minimap').forEach((node) => {
    node.remove()
  })
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.margin = '0'

  const css = collectDocumentCss()
  const serialized = new XMLSerializer().serializeToString(clone)
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <foreignObject width="100%" height="100%">
        <div xmlns="http://www.w3.org/1999/xhtml">
          <style>${css}</style>
          ${serialized}
        </div>
      </foreignObject>
    </svg>
  `

  const image = new Image()
  const svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  const dataUrl = await new Promise<string>((resolve, reject) => {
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
        URL.revokeObjectURL(svgUrl)
      }
    }
    image.onerror = () => {
      URL.revokeObjectURL(svgUrl)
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
