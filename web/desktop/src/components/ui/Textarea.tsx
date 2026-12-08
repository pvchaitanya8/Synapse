import { forwardRef, useCallback, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react'

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & { autoGrow?: boolean }

const Textarea = forwardRef<HTMLTextAreaElement, Props>(function Textarea(
  { className = '', autoGrow = false, onChange, ...props },
  ref,
) {
  const element = useRef<HTMLTextAreaElement | null>(null)
  const attach = useCallback((node: HTMLTextAreaElement | null) => {
    element.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }, [ref])
  const resize = useCallback(() => {
    const node = element.current
    if (!autoGrow || !node) return
    node.style.height = 'auto'
    const style = getComputedStyle(node)
    const border = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0)
    node.style.height = `${Math.ceil(node.scrollHeight + border)}px`
  }, [autoGrow])

  useLayoutEffect(() => {
    const node = element.current
    if (!autoGrow || !node) return
    const originalHeight = node.style.height
    resize()
    let width = node.getBoundingClientRect().width
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const nextWidth = node.getBoundingClientRect().width
      // Height changes are our own output; only width changes require another measurement.
      if (nextWidth !== width) { width = nextWidth; resize() }
    })
    observer?.observe(node)
    return () => { observer?.disconnect(); node.style.height = originalHeight }
  }, [autoGrow, resize])
  useLayoutEffect(() => { resize() }, [resize, props.value, props.rows])

  return <textarea ref={attach} className={`synapse-textarea resize-none ${className}`.trim()} {...props}
    onChange={event => { onChange?.(event); resize() }} />
})

export default Textarea
